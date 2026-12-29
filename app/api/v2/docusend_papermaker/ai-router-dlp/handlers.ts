import { hashToken } from "@/lib/api/auth/token";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
  type TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import {
  AiRouterDlpError,
  AiRouterDlpService,
  PrismaAiRouterDlpRepository,
  RequestActor,
  RoutingRequestSchema,
  TraceDeleteSchema,
  TraceListQuerySchema,
  TracePatchSchema,
} from "../../../../../lib/ai-router-dlp";

export interface AiRouterDlpHandlerDeps {
  service?: AiRouterDlpService;
  authDeps?: Partial<AuthDependencies>;
  authenticate?: (
    request: Request,
  ) => Promise<RequestActor | null> | RequestActor | null;
}

let defaultServiceSingleton: AiRouterDlpService | null = null;

function getDefaultService(): AiRouterDlpService {
  if (!defaultServiceSingleton) {
    defaultServiceSingleton = new AiRouterDlpService({
      repository: new PrismaAiRouterDlpRepository(),
    });
  }
  return defaultServiceSingleton;
}

function mapTeamRoleToActorRole(role: TeamMemberRole): RequestActor["role"] {
  if (role === "ADMIN") {
    return "ADMIN";
  }
  return "MEMBER";
}

function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : null;
}

async function resolveTeamIdFromBearer(
  request: Request,
  authDeps?: Partial<AuthDependencies>,
): Promise<string | null> {
  const bearer = extractBearerToken(request);
  if (!bearer) {
    return null;
  }
  const hashed = hashToken(bearer);
  if (authDeps?.findRestrictedToken) {
    const token = await authDeps.findRestrictedToken(hashed);
    return token?.teamId ?? null;
  }
  const { default: prisma } = await import("@/lib/prisma");
  const token = await prisma.restrictedToken.findUnique({
    where: { hashedKey: hashed },
    select: { teamId: true },
  });
  return token?.teamId ?? null;
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...(extraHeaders ?? {}),
    },
  });
}

function errorResponse(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.httpStatus,
    );
  }

  if (error instanceof AiRouterDlpError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      },
      error.status,
    );
  }

  const message =
    error instanceof Error ? error.message : "Internal server error";
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message,
      },
    },
    500,
  );
}

function assertTenantMatch(
  actor: RequestActor,
  requestedTeamId?: string,
): void {
  if (requestedTeamId && requestedTeamId !== actor.teamId) {
    throw new AiRouterDlpError(
      "FORBIDDEN",
      403,
      `Cross-tenant access denied for team ${requestedTeamId}`,
    );
  }
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new AiRouterDlpError(
      "VALIDATION_ERROR",
      400,
      "Request body must be valid JSON",
    );
  }
}

function readTeamIdFromBody(body: unknown): string | undefined {
  if (body && typeof body === "object") {
    const raw = (body as Record<string, unknown>).teamId;
    if (typeof raw === "string" && raw.trim().length > 0) {
      return raw.trim();
    }
  }
  return undefined;
}

export function createAiRouterDlpHandlers(deps: AiRouterDlpHandlerDeps = {}) {
  const resolveService = () => deps.service ?? getDefaultService();

  async function requireActor(
    request: Request,
    requestedTeamId?: string,
    allowedRoles: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"],
  ): Promise<RequestActor> {
    if (deps.authenticate) {
      const actor = await deps.authenticate(request);
      if (!actor || !actor.userId || !actor.teamId) {
        throw new AiRouterDlpError(
          "UNAUTHORIZED",
          401,
          "Authentication required",
        );
      }
      return actor;
    }

    const effectiveTeamId =
      requestedTeamId && requestedTeamId.trim().length > 0
        ? requestedTeamId.trim()
        : await resolveTeamIdFromBearer(request, deps.authDeps);

    if (!effectiveTeamId) {
      if (extractBearerToken(request)) {
        throw new AuthGuardError(
          401,
          "INVALID_TOKEN",
          "Authentication required: invalid bearer token.",
        );
      }
      if (deps.authDeps?.getSessionUserId) {
        const userId = await deps.authDeps.getSessionUserId();
        if (!userId) {
          throw new AuthGuardError(
            401,
            "UNAUTHORIZED",
            "Authentication required",
          );
        }
        throw new AuthGuardError(
          400,
          "MISSING_TEAM_ID",
          "A valid teamId is required.",
        );
      }
      throw new AuthGuardError(401, "UNAUTHORIZED", "Authentication required");
    }

    const context = await requireTeamAuth({
      request,
      teamId: effectiveTeamId,
      allowedRoles,
      deps: deps.authDeps,
    });

    return {
      userId: context.userId,
      teamId: context.teamId,
      role: mapTeamRoleToActorRole(context.role),
    };
  }

  async function handleGet(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const rawTeamId = url.searchParams.get("teamId") ?? undefined;
      const actor = await requireActor(request, rawTeamId);

      const parsed = TraceListQuerySchema.safeParse({
        teamId: rawTeamId,
        status: url.searchParams.get("status") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
        includeDeleted: url.searchParams.get("includeDeleted") ?? undefined,
        stream: url.searchParams.get("stream") ?? undefined,
      });

      if (!parsed.success) {
        throw new AiRouterDlpError(
          "VALIDATION_ERROR",
          400,
          "Invalid query parameters",
          parsed.error.flatten(),
        );
      }

      assertTenantMatch(actor, parsed.data.teamId);

      const service = resolveService();
      const result = await service.listTracesAndLedger(actor, {
        status: parsed.data.status,
        limit: parsed.data.limit,
        includeDeleted: parsed.data.includeDeleted,
      });

      const wantsSse =
        parsed.data.stream === true ||
        (request.headers.get("accept") ?? "").includes("text/event-stream");

      if (wantsSse) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const snapshotFrame = `event: trace.snapshot\ndata: ${JSON.stringify(
              {
                traces: result.traces,
                ledger: result.ledger,
              },
            )}\n\n`;
            const cloudEventFrame = `event: cloud_event\ndata: ${JSON.stringify(
              result.cloudEvent,
            )}\n\n`;
            controller.enqueue(encoder.encode(snapshotFrame));
            controller.enqueue(encoder.encode(cloudEventFrame));
            controller.close();
          },
        });

        return new Response(stream, {
          status: 200,
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store",
            connection: "keep-alive",
          },
        });
      }

      return jsonResponse(result, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function handlePost(request: Request): Promise<Response> {
    try {
      let body: unknown;
      let bodyParseError: unknown = null;
      try {
        body = await parseJsonBody(request);
      } catch (err) {
        bodyParseError = err;
      }

      const actor = await requireActor(request, readTeamIdFromBody(body));
      if (bodyParseError) {
        throw bodyParseError;
      }
      if (actor.role === "VIEWER") {
        throw new AiRouterDlpError(
          "FORBIDDEN",
          403,
          "VIEWER role cannot execute AI routing requests",
        );
      }

      const parsed = RoutingRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new AiRouterDlpError(
          "VALIDATION_ERROR",
          400,
          "Invalid AI routing request payload",
          parsed.error.flatten(),
        );
      }

      assertTenantMatch(actor, parsed.data.teamId);

      const service = resolveService();
      const result = await service.routeAndRecord(actor, parsed.data);
      return jsonResponse(result, result.idempotentReplay ? 200 : 201);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function handlePatch(request: Request): Promise<Response> {
    try {
      let body: unknown;
      let bodyParseError: unknown = null;
      try {
        body = await parseJsonBody(request);
      } catch (err) {
        bodyParseError = err;
      }

      const actor = await requireActor(request, readTeamIdFromBody(body));
      if (bodyParseError) {
        throw bodyParseError;
      }
      if (actor.role === "VIEWER") {
        throw new AiRouterDlpError(
          "FORBIDDEN",
          403,
          "VIEWER role cannot update AI routing traces or budgets",
        );
      }

      const parsed = TracePatchSchema.safeParse(body);
      if (!parsed.success) {
        throw new AiRouterDlpError(
          "VALIDATION_ERROR",
          400,
          "Invalid PATCH payload",
          parsed.error.flatten(),
        );
      }

      assertTenantMatch(actor, parsed.data.teamId);

      const service = resolveService();
      const result = await service.patchTraceOrBudget(actor, parsed.data);
      return jsonResponse(result, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function handleDelete(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      let rawInput: Record<string, unknown> = {
        id: url.searchParams.get("id") ?? undefined,
        teamId: url.searchParams.get("teamId") ?? undefined,
        expectedVersion: url.searchParams.get("expectedVersion")
          ? Number(url.searchParams.get("expectedVersion"))
          : undefined,
      };

      if (!rawInput.id) {
        const contentLength = request.headers.get("content-length");
        if (contentLength !== "0") {
          try {
            const body = (await request.json()) as Record<string, unknown>;
            if (body && typeof body === "object") {
              rawInput = { ...rawInput, ...body };
            }
          } catch {
            // Fall through to Zod validation so missing id returns 400
          }
        }
      }

      const actor = await requireActor(
        request,
        typeof rawInput.teamId === "string" ? rawInput.teamId : undefined,
      );
      if (actor.role === "VIEWER") {
        throw new AiRouterDlpError(
          "FORBIDDEN",
          403,
          "VIEWER role cannot delete AI routing traces",
        );
      }

      const parsed = TraceDeleteSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new AiRouterDlpError(
          "VALIDATION_ERROR",
          400,
          "Invalid DELETE parameters",
          parsed.error.flatten(),
        );
      }

      assertTenantMatch(actor, parsed.data.teamId);

      const service = resolveService();
      const result = await service.deleteTrace(actor, parsed.data);
      return jsonResponse(result, 200);
    } catch (error) {
      return errorResponse(error);
    }
  }

  return {
    handleGet,
    handlePost,
    handlePatch,
    handleDelete,
  };
}

const defaultHandlers = createAiRouterDlpHandlers();

export const handleGet = defaultHandlers.handleGet;
export const handlePost = defaultHandlers.handlePost;
export const handlePatch = defaultHandlers.handlePatch;
export const handleDelete = defaultHandlers.handleDelete;
