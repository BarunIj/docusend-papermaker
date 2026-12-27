import { hashToken } from "@/lib/api/auth/token";
import { normalizeTokenScopes } from "@/lib/oauth/scopes";

export type TeamMemberRole = "ADMIN" | "MANAGER" | "MEMBER";

export interface AuthenticatedTeamContext {
  userId: string;
  teamId: string;
  role: TeamMemberRole;
  authMethod: "session" | "restricted_token";
}

export class AuthGuardError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.name = "AuthGuardError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export interface AuthDependencies {
  getSessionUserId: () => Promise<string | null>;
  findRestrictedToken: (hashedToken: string) => Promise<{
    teamId: string;
    userId: string;
    subjectType: string;
    mode: string;
    scopes: string | null;
    expires: Date | null;
  } | null>;
  findUserTeamMembership: (
    userId: string,
    teamId: string,
  ) => Promise<{
    role: string;
    status: string;
    blockedAt: Date | null;
  } | null>;
}

const SPOOFABLE_AUTH_HEADERS = [
  "x-tenant-id",
  "x-actor-roles",
  "x-actor-permissions",
  "x-actor-id",
];

export async function resolveSessionUserId(
  user: { id?: string; email?: string | null } | undefined,
  findUserByEmail: (email: string) => Promise<{ id: string } | null>,
): Promise<string | null> {
  if (user?.id) {
    return user.id;
  }
  if (user?.email) {
    const dbUser = await findUserByEmail(user.email);
    return dbUser?.id ?? null;
  }
  return null;
}

export function sessionEmailLookup(email: string) {
  return { where: { email }, select: { id: true } } as const;
}

export function restrictedTokenLookup(hashedToken: string) {
  return {
    where: { hashedKey: hashedToken },
    select: {
      teamId: true,
      userId: true,
      subjectType: true,
      mode: true,
      scopes: true,
      expires: true,
    },
  } as const;
}

export function teamMembershipLookup(userId: string, teamId: string) {
  return {
    where: { userId_teamId: { userId, teamId } },
    select: {
      role: true,
      status: true,
      blockedAt: true,
    },
  } as const;
}

const DEFAULT_AUTH_DEPS: AuthDependencies = {
  async getSessionUserId(): Promise<string | null> {
    const [{ getServerSession }, { authOptions }, { default: prisma }] =
      await Promise.all([
        import("next-auth"),
        import("@/lib/auth/auth-options"),
        import("@/lib/prisma"),
      ]);
    const session = await getServerSession(authOptions);
    const user = session?.user as
      | { id?: string; email?: string | null }
      | undefined;
    return resolveSessionUserId(user, (email) =>
      prisma.user.findUnique(sessionEmailLookup(email)),
    );
  },

  async findRestrictedToken(hashedToken: string) {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma.restrictedToken.findUnique(
      restrictedTokenLookup(hashedToken),
    );
  },

  async findUserTeamMembership(userId: string, teamId: string) {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma.userTeam.findUnique(teamMembershipLookup(userId, teamId));
  },
};

function normalizeRole(rawRole: string): TeamMemberRole | null {
  const upper = rawRole.trim().toUpperCase();
  if (upper === "ADMIN" || upper === "MANAGER" || upper === "MEMBER") {
    return upper;
  }
  return null;
}

function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : null;
}

export interface RequireTeamAuthOptions {
  request: Request;
  teamId: string;
  allowedRoles?: TeamMemberRole[];
  deps?: Partial<AuthDependencies>;
}

/**
 * Fail-closed server-side authentication and RBAC guard for DocuSend v2 APIs.
 *
 * Security guarantees:
 * 1. Explicitly rejects spoofable client-supplied headers (x-tenant-id, x-actor-roles,
 *    x-actor-permissions, x-actor-id) with 403 Forbidden.
 * 2. Authenticates strictly via verified NextAuth server session or SHA-256 hashed
 *    RestrictedToken lookup in PostgreSQL.
 * 3. Verifies active, unblocked UserTeam membership for the requested teamId and enforces
 *    allowedRoles (empty allowedRoles fails closed).
 */
export async function requireTeamAuth(
  options: RequireTeamAuthOptions,
): Promise<AuthenticatedTeamContext> {
  const { request, teamId, allowedRoles } = options;
  const deps: AuthDependencies = {
    ...DEFAULT_AUTH_DEPS,
    ...(options.deps ?? {}),
  };

  if (!teamId || !teamId.trim()) {
    throw new AuthGuardError(
      400,
      "MISSING_TEAM_ID",
      "A valid teamId is required.",
    );
  }

  for (const forbiddenHeader of SPOOFABLE_AUTH_HEADERS) {
    if (request.headers.has(forbiddenHeader)) {
      throw new AuthGuardError(
        403,
        "SPOOFED_AUTH_HEADER_REJECTED",
        `Client-supplied identity header "${forbiddenHeader}" is forbidden.`,
      );
    }
  }

  if (allowedRoles !== undefined && allowedRoles.length === 0) {
    throw new AuthGuardError(
      403,
      "EMPTY_ALLOWED_ROLES",
      "Access denied: allowedRoles cannot be empty.",
    );
  }

  let userId: string | null = null;
  let authMethod: "session" | "restricted_token" = "session";

  const bearer = extractBearerToken(request);
  if (!bearer && request.headers.has("authorization")) {
    throw new AuthGuardError(
      401,
      "INVALID_TOKEN",
      "A bearer token is required.",
    );
  }
  if (bearer) {
    const hashed = hashToken(bearer);
    const tokenRecord = await deps.findRestrictedToken(hashed);
    if (!tokenRecord) {
      throw new AuthGuardError(
        401,
        "INVALID_TOKEN",
        "Authentication required: invalid bearer token.",
      );
    }
    if (tokenRecord.expires && tokenRecord.expires.getTime() <= Date.now()) {
      throw new AuthGuardError(
        401,
        "EXPIRED_TOKEN",
        "Authentication required: bearer token has expired.",
      );
    }
    if (tokenRecord.teamId !== teamId) {
      throw new AuthGuardError(
        403,
        "CROSS_TENANT_TOKEN",
        "Forbidden: token is not scoped to the requested team.",
      );
    }
    // These management operations span several resources. Granular link or
    // document scopes alone do not grant access to billing or team settings.
    const scopes = normalizeTokenScopes(tokenRecord.scopes);
    if (
      tokenRecord.mode !== "live" ||
      tokenRecord.subjectType !== "user" ||
      !(
        scopes?.includes("apis.all") ||
        (request.method === "GET" && scopes?.includes("apis.read"))
      )
    ) {
      throw new AuthGuardError(
        403,
        "INSUFFICIENT_TOKEN_SCOPE",
        "This credential cannot access the requested operation.",
      );
    }
    userId = tokenRecord.userId;
    authMethod = "restricted_token";
  } else {
    userId = await deps.getSessionUserId();
    if (!userId) {
      throw new AuthGuardError(
        401,
        "UNAUTHENTICATED",
        "Authentication required: no valid server session.",
      );
    }
  }

  const membership = await deps.findUserTeamMembership(userId, teamId);
  if (!membership) {
    throw new AuthGuardError(
      403,
      "TEAM_MEMBERSHIP_REQUIRED",
      "Forbidden: user is not a member of the requested team.",
    );
  }
  if (membership.blockedAt !== null) {
    throw new AuthGuardError(
      403,
      "MEMBER_BLOCKED",
      "Forbidden: team membership is blocked.",
    );
  }
  if (membership.status.toUpperCase() !== "ACTIVE") {
    throw new AuthGuardError(
      403,
      "MEMBER_INACTIVE",
      `Forbidden: team membership status is ${membership.status}.`,
    );
  }

  const normalizedRole = normalizeRole(membership.role);
  if (!normalizedRole) {
    throw new AuthGuardError(
      403,
      "UNKNOWN_ROLE",
      "Forbidden: unrecognized team membership role.",
    );
  }

  const effectiveAllowed = allowedRoles ?? ["ADMIN", "MANAGER", "MEMBER"];
  if (!effectiveAllowed.includes(normalizedRole)) {
    throw new AuthGuardError(
      403,
      "INSUFFICIENT_ROLE",
      `Forbidden: role ${normalizedRole} is not permitted for this action.`,
    );
  }

  return {
    userId,
    teamId,
    role: normalizedRole,
    authMethod,
  };
}

export async function requireAuthenticatedTeamMember(
  request: Request,
  teamId: string,
  allowedRoles?: TeamMemberRole[],
  deps?: Partial<AuthDependencies>,
): Promise<AuthenticatedTeamContext> {
  return requireTeamAuth({ request, teamId, allowedRoles, deps });
}
