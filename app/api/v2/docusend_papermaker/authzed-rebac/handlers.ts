import { ZodError } from "zod";
import { hashToken } from "@/lib/api/auth/token";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
  type TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import {
  createSseProgressResponse,
  EnvConfigError,
} from "@/lib/api/v2/docusend-env";
import {
  AuthzedRebacError,
  AuthzedRebacService,
  buildSseProgressFrames,
  createAuthzedIncidentSchema,
  deleteAuthzedIncidentSchema,
  listAuthzedIncidentsQuerySchema,
  replayOutboxActionSchema,
  updateAuthzedIncidentSchema,
  type AuthzedActorContext,
} from "@/lib/authzed-rebac";

export interface AuthzedRebacHandlerDeps {
  service?: AuthzedRebacService;
  authDeps?: Partial<AuthDependencies>;
  resolveActor?: (
    request: Request,
  ) => Promise<AuthzedActorContext | null> | AuthzedActorContext | null;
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

function wantsSse(request: Request, streamParam?: string): boolean {
  if (streamParam === "sse") return true;
  const accept = request.headers.get("accept") ?? "";
  return accept.toLowerCase().includes("text/event-stream");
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
      ...extraHeaders,
    },
  });
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }
  if (error instanceof ZodError) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Request validation failed.",
        issues: error.issues,
      },
      400,
    );
  }
  if (error instanceof AuthzedRebacError) {
    const extraHeaders: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      extraHeaders["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
      error.httpStatus,
      extraHeaders,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }
  if (error instanceof SyntaxError) {
    return jsonResponse(
      {
        error: "INVALID_JSON",
        message: "Malformed JSON request body.",
      },
      400,
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_SERVER_ERROR",
      message:
        error instanceof Error
          ? error.message
          : "An unexpected error occurred.",
    },
    500,
  );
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

export function createAuthzedRebacHandlers(deps: AuthzedRebacHandlerDeps = {}) {
  const service = deps.service ?? new AuthzedRebacService();

  async function requireActor(
    request: Request,
    requestedTeamId?: string,
    allowedRoles: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"],
  ): Promise<AuthzedActorContext> {
    if (deps.resolveActor) {
      const actor = await deps.resolveActor(request);
      if (!actor || !actor.userId || !actor.teamId) {
        throw new AuthzedRebacError(
          401,
          "UNAUTHORIZED",
          "Authentication required.",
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
            "Authentication required.",
          );
        }
        throw new AuthGuardError(
          400,
          "MISSING_TEAM_ID",
          "A valid teamId is required.",
        );
      }
      throw new AuthGuardError(401, "UNAUTHORIZED", "Authentication required.");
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
      role: context.role,
    };
  }

  async function GET(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const id = url.searchParams.get("id")?.trim();
      const rawTeamId = url.searchParams.get("teamId")?.trim() || undefined;
      const actor = await requireActor(request, rawTeamId);
      const teamId = rawTeamId || actor.teamId;
      const streamParam = url.searchParams.get("stream") ?? undefined;

      if (id) {
        const incident = await service.getIncident(actor, teamId, id);
        if (wantsSse(request, streamParam)) {
          const frames = buildSseProgressFrames({
            stage: "incident.fetched",
            teamId,
            summary: { incident },
          });
          return createSseProgressResponse(frames, 200);
        }
        return jsonResponse({ data: incident }, 200);
      }

      const parsed = listAuthzedIncidentsQuerySchema.parse({
        teamId,
        status: url.searchParams.get("status") ?? undefined,
        objectType: url.searchParams.get("objectType") ?? undefined,
        subjectId: url.searchParams.get("subjectId") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
        cursor: url.searchParams.get("cursor") ?? undefined,
        stream: streamParam,
      });

      const incidents = await service.listIncidents(actor, parsed);

      if (wantsSse(request, parsed.stream)) {
        const frames = buildSseProgressFrames({
          stage: "incidents.listed",
          teamId: parsed.teamId,
          summary: {
            teamId: parsed.teamId,
            count: incidents.length,
            incidents,
          },
        });
        return createSseProgressResponse(frames, 200);
      }

      return jsonResponse(
        {
          data: incidents,
          meta: {
            teamId: parsed.teamId,
            count: incidents.length,
            nextCursor:
              incidents.length === parsed.limit
                ? (incidents[incidents.length - 1]?.id ?? null)
                : null,
          },
        },
        200,
      );
    } catch (error) {
      return handleError(error);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const streamParam = url.searchParams.get("stream") ?? undefined;
      let body: Record<string, unknown> = {};
      let bodyParseError: unknown = null;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch (err) {
        bodyParseError = err;
      }

      const actor = await requireActor(request, readTeamIdFromBody(body));
      if (bodyParseError) {
        throw bodyParseError;
      }

      if (
        body.action === "replay_outbox" ||
        url.searchParams.get("action") === "replay_outbox"
      ) {
        const parsedReplay = replayOutboxActionSchema.parse({
          action: "replay_outbox",
          teamId: body.teamId ?? actor.teamId,
          limit: body.limit,
        });
        const replayResult = await service.replayPendingOutbox(
          actor,
          parsedReplay.teamId,
          parsedReplay.limit,
        );
        if (wantsSse(request, streamParam)) {
          const frames = buildSseProgressFrames({
            stage: "outbox.replayed",
            teamId: parsedReplay.teamId,
            cloudEvent: replayResult.events[replayResult.events.length - 1],
            summary: replayResult as unknown as Record<string, unknown>,
          });
          return createSseProgressResponse(frames, 200);
        }
        return jsonResponse({ data: replayResult }, 200);
      }

      const parsed = createAuthzedIncidentSchema.parse({
        ...body,
        teamId: body.teamId ?? actor.teamId,
      });

      const result = await service.createIncident(actor, parsed);
      const status = result.idempotentReplay ? 200 : 201;

      if (wantsSse(request, streamParam)) {
        const frames = buildSseProgressFrames({
          stage: result.idempotentReplay
            ? "incident.idempotent_replay"
            : "incident.created",
          teamId: parsed.teamId,
          cloudEvent: result.cloudEvent,
          summary: {
            incident: result.incident,
            idempotentReplay: result.idempotentReplay,
            consistency: result.consistency,
          },
        });
        return createSseProgressResponse(frames, status);
      }

      return jsonResponse(
        {
          data: result.incident,
          idempotentReplay: result.idempotentReplay,
          cloudEvent: result.cloudEvent,
          consistency: result.consistency,
        },
        status,
      );
    } catch (error) {
      return handleError(error);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    try {
      let body: Record<string, unknown> = {};
      let bodyParseError: unknown = null;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch (err) {
        bodyParseError = err;
      }

      const actor = await requireActor(request, readTeamIdFromBody(body));
      if (bodyParseError) {
        throw bodyParseError;
      }

      const parsed = updateAuthzedIncidentSchema.parse({
        ...body,
        teamId: body.teamId ?? actor.teamId,
      });

      const result = await service.updateIncident(actor, parsed);
      return jsonResponse(
        {
          data: result.incident,
          cloudEvent: result.cloudEvent,
          ...(result.consistency ? { consistency: result.consistency } : {}),
        },
        200,
      );
    } catch (error) {
      return handleError(error);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      let body: Record<string, unknown> = {};
      if (request.headers.get("content-type")?.includes("application/json")) {
        const text = await request.text();
        if (text.trim().length > 0) {
          body = JSON.parse(text) as Record<string, unknown>;
        }
      }

      const rawTeamId =
        url.searchParams.get("teamId")?.trim() ||
        readTeamIdFromBody(body) ||
        undefined;
      const actor = await requireActor(request, rawTeamId);

      const parsed = deleteAuthzedIncidentSchema.parse({
        id: url.searchParams.get("id") ?? body.id,
        teamId: rawTeamId ?? actor.teamId,
      });

      const result = await service.deleteIncident(actor, parsed);
      return jsonResponse(
        {
          data: {
            id: result.id,
            teamId: result.teamId,
            deleted: result.deleted,
            deletedOutboxCount: result.deletedOutboxCount,
          },
          cloudEvent: result.cloudEvent,
        },
        200,
      );
    } catch (error) {
      return handleError(error);
    }
  }

  return { GET, POST, PATCH, DELETE, service };
}

const defaultHandlers = createAuthzedRebacHandlers();

export const handleGet = defaultHandlers.GET;
export const handlePost = defaultHandlers.POST;
export const handlePatch = defaultHandlers.PATCH;
export const handleDelete = defaultHandlers.DELETE;
