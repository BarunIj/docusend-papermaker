import { z } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
  type TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  getDefaultLiveCobrowsingService,
  LiveCobrowsingError,
  type LiveCobrowsingService,
} from "@/lib/live-cobrowsing";

const READ_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"];
const WRITE_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"];
const DELETE_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER"];

const getQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  sessionId: z.string().trim().min(1).optional(),
  dataroomId: z.string().trim().min(1).optional(),
  status: z.enum(["ACTIVE", "PAUSED", "DEGRADED", "ENDED"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  format: z.enum(["json", "sse"]).optional(),
  includeUsage: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

const actionItemInputSchema = z.object({
  text: z.string().trim().min(1).max(500),
  assignee: z.string().trim().min(1).max(160).optional(),
  dueDate: z.string().trim().min(1).max(64).optional(),
  source: z.enum(["R38_AUTO_LOGGED", "HOST_MANUAL"]).optional(),
});

const createBodySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  dataroomId: z.string().trim().min(1, "dataroomId is required"),
  documentId: z.string().trim().min(1, "documentId is required"),
  title: z.string().trim().min(1, "title is required").max(200),
  currentPage: z.number().int().min(1).max(10000).optional(),
  pointerX: z.number().finite().min(0).max(10000).optional(),
  pointerY: z.number().finite().min(0).max(10000).optional(),
  pointerSyncMs: z.number().int().min(0).max(60000).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
  actionItems: z.array(actionItemInputSchema).max(50).optional(),
});

const patchBodySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  sessionId: z.string().trim().min(1, "sessionId is required"),
  expectedVersion: z.number().int().min(1, "expectedVersion must be >= 1"),
  title: z.string().trim().min(1).max(200).optional(),
  status: z.enum(["ACTIVE", "PAUSED", "DEGRADED", "ENDED"]).optional(),
  currentPage: z.number().int().min(1).max(10000).optional(),
  pointerX: z.number().finite().min(0).max(10000).optional(),
  pointerY: z.number().finite().min(0).max(10000).optional(),
  pointerSyncMs: z.number().int().min(0).max(60000).optional(),
  reconnectSequence: z.number().int().min(1).optional(),
  appendActionItem: actionItemInputSchema.optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

const deleteBodySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  sessionId: z.string().trim().min(1, "sessionId is required"),
  expectedVersion: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

export interface LiveCobrowsingHandlerDeps {
  service?: LiveCobrowsingService;
  authDeps?: Partial<AuthDependencies>;
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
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

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof LiveCobrowsingError) {
    const extraHeaders: Record<string, string> = {};
    if (
      error.httpStatus === 429 &&
      typeof error.details?.retryAfterSec === "number"
    ) {
      extraHeaders["retry-after"] = String(error.details.retryAfterSec);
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
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof z.ZodError) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Invalid request payload.",
        issues: error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      400,
    );
  }
  if (error instanceof SyntaxError) {
    return jsonResponse(
      { error: "INVALID_JSON", message: "Request body must be valid JSON." },
      400,
    );
  }
  return jsonResponse(
    { error: "INTERNAL_ERROR", message: "An unexpected error occurred." },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  const raw = await request.text();
  if (!raw.trim()) {
    throw new SyntaxError("Empty JSON body");
  }
  return JSON.parse(raw);
}

function getIdempotencyKeyHeader(request: Request): string | undefined {
  const val = request.headers.get("idempotency-key")?.trim();
  return val && val.length > 0 ? val : undefined;
}

export async function handleGetLiveCobrowsing(
  request: Request,
  deps: LiveCobrowsingHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const rawParams = {
      teamId: url.searchParams.get("teamId") ?? "",
      sessionId: url.searchParams.get("sessionId") ?? undefined,
      dataroomId: url.searchParams.get("dataroomId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
      format: url.searchParams.get("format") ?? undefined,
      includeUsage: url.searchParams.get("includeUsage") ?? undefined,
    };

    const parsed = getQuerySchema.parse(rawParams);
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: READ_ROLES,
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultLiveCobrowsingService();

    if (parsed.sessionId) {
      const session = await service.getSession(auth.teamId, parsed.sessionId);
      if (parsed.format === "sse") {
        return service.buildSseResponse([session], 200);
      }
      const usageEvents = parsed.includeUsage
        ? await service.listUsageEvents(auth.teamId, session.id, 50)
        : undefined;
      return jsonResponse(
        {
          session,
          degraded: service.isTenantDegraded(auth.teamId),
          ...(usageEvents ? { usageEvents } : {}),
        },
        200,
      );
    }

    const result = await service.listSessions({
      teamId: auth.teamId,
      dataroomId: parsed.dataroomId,
      status: parsed.status,
      limit: parsed.limit,
    });

    if (parsed.format === "sse") {
      return service.buildSseResponse(result.sessions, 200);
    }

    const usageEvents = parsed.includeUsage
      ? await service.listUsageEvents(auth.teamId, undefined, 50)
      : undefined;

    return jsonResponse(
      {
        sessions: result.sessions,
        count: result.sessions.length,
        degraded: result.degraded,
        ...(usageEvents ? { usageEvents } : {}),
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostLiveCobrowsing(
  request: Request,
  deps: LiveCobrowsingHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = createBodySchema.parse(rawBody);
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: WRITE_ROLES,
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultLiveCobrowsingService();
    const idempotencyKey =
      parsed.idempotencyKey ?? getIdempotencyKeyHeader(request);

    const result = await service.createSession({
      teamId: auth.teamId,
      dataroomId: parsed.dataroomId,
      documentId: parsed.documentId,
      hostUserId: auth.userId,
      title: parsed.title,
      currentPage: parsed.currentPage,
      pointerX: parsed.pointerX,
      pointerY: parsed.pointerY,
      pointerSyncMs: parsed.pointerSyncMs,
      idempotencyKey,
      actionItems: parsed.actionItems,
    });

    return jsonResponse(
      {
        session: result.session,
        replayed: result.replayed,
        cloudEvent: result.event,
      },
      result.replayed ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatchLiveCobrowsing(
  request: Request,
  deps: LiveCobrowsingHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = patchBodySchema.parse(rawBody);
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: WRITE_ROLES,
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultLiveCobrowsingService();
    const idempotencyKey =
      parsed.idempotencyKey ?? getIdempotencyKeyHeader(request);

    const result = await service.updateSession({
      teamId: auth.teamId,
      sessionId: parsed.sessionId,
      actorId: auth.userId,
      expectedVersion: parsed.expectedVersion,
      title: parsed.title,
      status: parsed.status,
      currentPage: parsed.currentPage,
      pointerX: parsed.pointerX,
      pointerY: parsed.pointerY,
      pointerSyncMs: parsed.pointerSyncMs,
      reconnectSequence: parsed.reconnectSequence,
      appendActionItem: parsed.appendActionItem,
      idempotencyKey,
    });

    return jsonResponse(
      {
        session: result.session,
        reconciled: result.reconciled,
        cloudEvent: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteLiveCobrowsing(
  request: Request,
  deps: LiveCobrowsingHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const queryTeamId = url.searchParams.get("teamId");
    const querySessionId = url.searchParams.get("sessionId");
    const queryVersion = url.searchParams.get("expectedVersion");

    let rawInput: Record<string, unknown>;
    if (queryTeamId && querySessionId) {
      rawInput = {
        teamId: queryTeamId,
        sessionId: querySessionId,
        expectedVersion: queryVersion ? Number(queryVersion) : undefined,
        idempotencyKey: getIdempotencyKeyHeader(request),
      };
    } else {
      const body = await parseJsonBody(request);
      rawInput =
        typeof body === "object" && body !== null
          ? (body as Record<string, unknown>)
          : {};
    }

    const parsed = deleteBodySchema.parse(rawInput);
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: DELETE_ROLES,
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultLiveCobrowsingService();
    const result = await service.deleteSession({
      teamId: auth.teamId,
      sessionId: parsed.sessionId,
      actorId: auth.userId,
      expectedVersion: parsed.expectedVersion,
      idempotencyKey: parsed.idempotencyKey ?? getIdempotencyKeyHeader(request),
    });

    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
