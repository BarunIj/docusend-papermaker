import { ZodError } from "zod";

import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  type SseProgressFrame,
  createSseProgressResponse,
} from "@/lib/api/v2/docusend-env";
import {
  CloudEventsOutboxError,
  CloudEventsOutboxService,
  deleteOutboxQuerySchema,
  enqueueOutboxBodySchema,
  getDefaultCloudEventsOutboxService,
  listOutboxQuerySchema,
  transitionOutboxBodySchema,
} from "@/lib/cloudevents-outbox";

export interface CloudEventsOutboxHandlerDeps {
  service?: CloudEventsOutboxService;
  authDeps?: Partial<AuthDependencies>;
}

function wantsSseStream(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  if (accept.toLowerCase().includes("text/event-stream")) {
    return true;
  }
  try {
    const url = new URL(request.url);
    return url.searchParams.get("stream") === "true";
  } catch {
    return false;
  }
}

function jsonNoStore(
  body: Record<string, unknown>,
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

function handleError(error: unknown): Response {
  if (error instanceof ZodError) {
    return jsonNoStore(
      {
        error: "VALIDATION_ERROR",
        message: "Request validation failed.",
        issues: error.issues,
      },
      400,
    );
  }
  if (error instanceof AuthGuardError) {
    return jsonNoStore(
      {
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }
  if (error instanceof CloudEventsOutboxError) {
    const extraHeaders: Record<string, string> = {};
    if (
      error.httpStatus === 429 &&
      typeof error.details?.retryAfterSec === "number"
    ) {
      extraHeaders["retry-after"] = String(error.details.retryAfterSec);
    }
    return jsonNoStore(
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
    return jsonNoStore(
      {
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }
  return jsonNoStore(
    {
      error: "INTERNAL_SERVER_ERROR",
      message: "An unexpected error occurred.",
    },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new CloudEventsOutboxError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

function respondWithOptionalSse(
  request: Request,
  payload: Record<string, unknown>,
  frames: SseProgressFrame[],
  status = 200,
): Response {
  if (wantsSseStream(request)) {
    return createSseProgressResponse(frames, status);
  }
  return jsonNoStore(payload, status);
}

export async function handleGetCloudEventsOutbox(
  request: Request,
  deps?: CloudEventsOutboxHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listOutboxQuerySchema.parse({
      teamId: url.searchParams.get("teamId") ?? "",
      status: url.searchParams.get("status") ?? undefined,
      eventType: url.searchParams.get("eventType") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
      offset: url.searchParams.get("offset") ?? undefined,
    });

    await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultCloudEventsOutboxService();
    const result = await service.list(parsed);

    return respondWithOptionalSse(
      request,
      { ok: true, ...result },
      [
        {
          event: "progress",
          data: { phase: "querying_outbox", teamId: parsed.teamId },
        },
        {
          event: "complete",
          data: { ok: true, ...result },
        },
      ],
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostCloudEventsOutbox(
  request: Request,
  deps?: CloudEventsOutboxHandlerDeps,
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = enqueueOutboxBodySchema.parse(rawBody);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultCloudEventsOutboxService();
    const result = await service.enqueue(parsed, auth.userId);
    const status = result.replayed ? 200 : 201;

    return respondWithOptionalSse(
      request,
      { ok: true, ...result },
      [
        {
          event: "progress",
          data: {
            phase: result.replayed ? "idempotency_replayed" : "outbox_enqueued",
            idempotencyKey: parsed.idempotencyKey,
          },
        },
        {
          event: "cloudevent",
          data: result.cloudEvent as unknown as Record<string, unknown>,
        },
        {
          event: "complete",
          data: { ok: true, ...result },
        },
      ],
      status,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatchCloudEventsOutbox(
  request: Request,
  deps?: CloudEventsOutboxHandlerDeps,
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = transitionOutboxBodySchema.parse(rawBody);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultCloudEventsOutboxService();
    const result = await service.transition(parsed, auth.userId);

    return respondWithOptionalSse(
      request,
      { ok: true, ...result },
      [
        {
          event: "progress",
          data: {
            phase: "transition_applied",
            action: parsed.action,
            status: result.record.status,
          },
        },
        {
          event: "cloudevent",
          data: result.cloudEvent as unknown as Record<string, unknown>,
        },
        {
          event: "complete",
          data: { ok: true, ...result },
        },
      ],
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteCloudEventsOutbox(
  request: Request,
  deps?: CloudEventsOutboxHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = deleteOutboxQuerySchema.parse({
      teamId: url.searchParams.get("teamId") ?? "",
      id: url.searchParams.get("id") ?? "",
      expectedVersion: url.searchParams.get("expectedVersion") ?? undefined,
    });

    await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultCloudEventsOutboxService();
    const result = await service.delete(parsed);

    return respondWithOptionalSse(
      request,
      { ok: true, ...result },
      [
        {
          event: "progress",
          data: { phase: "deleting_outbox_record", id: parsed.id },
        },
        {
          event: "complete",
          data: { ok: true, ...result },
        },
      ],
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}
