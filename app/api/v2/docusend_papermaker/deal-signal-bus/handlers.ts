import { z } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import {
  createSseProgressResponse,
  EnvConfigError,
} from "@/lib/api/v2/docusend-env";
import {
  DealSignalBusError,
  DealSignalBusService,
  PrismaDealSignalBusRepository,
} from "@/lib/deal-signal-bus";

const workflowBusTargetSchema = z.enum([
  "R03_N8N",
  "R03_TEMPORAL",
  "R03_ZAPIER",
  "WEBHOOK",
]);

const subscriptionStatusSchema = z.enum([
  "ACTIVE",
  "PAUSED",
  "FILTERED_NOISE",
  "RETRYING",
  "DEAD_LETTERED",
]);

const signalFilterSchema = z.record(z.unknown()).optional();

const createBodySchema = z.object({
  teamId: z.string().min(1),
  targetUrl: z.string().min(1).max(2048),
  workflowBusTarget: workflowBusTargetSchema.optional(),
  minDwellSeconds: z.number().int().min(0).max(86400).optional(),
  maxRetries: z.number().int().min(1).max(20).optional(),
  signalFilterJson: signalFilterSchema,
  idempotencyKey: z.string().min(1).max(255).optional(),
});

const dispatchSignalSchema = z.object({
  signalId: z.string().min(1).max(255),
  dealId: z.string().min(1).max(255).optional(),
  eventType: z.string().min(1).max(128),
  dwellSeconds: z.number().min(0).max(86400),
  score: z.number().min(0).max(100).optional(),
  occurredAt: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
});

const patchBodySchema = z.object({
  teamId: z.string().min(1),
  id: z.string().min(1),
  version: z.number().int().min(1),
  action: z.enum(["update", "dispatch"]).optional(),
  targetUrl: z.string().min(1).max(2048).optional(),
  workflowBusTarget: workflowBusTargetSchema.optional(),
  status: subscriptionStatusSchema.optional(),
  minDwellSeconds: z.number().int().min(0).max(86400).optional(),
  maxRetries: z.number().int().min(1).max(20).optional(),
  signalFilterJson: signalFilterSchema,
  signal: dispatchSignalSchema.optional(),
  simulateFailure: z.boolean().optional(),
  failureReason: z.string().min(1).max(255).optional(),
  idempotencyKey: z.string().min(1).max(255).optional(),
});

const deleteBodySchema = z.object({
  teamId: z.string().min(1),
  id: z.string().min(1),
  version: z.number().int().min(1).optional(),
});

const getQuerySchema = z.object({
  teamId: z.string().min(1),
  format: z.enum(["json", "sse", "cloudevents"]).optional(),
});

export interface DealSignalBusHandlerDeps {
  service?: DealSignalBusService;
  authDeps?: Partial<AuthDependencies>;
}

let cachedDefaultService: DealSignalBusService | null = null;

export function getDefaultDealSignalBusService(): DealSignalBusService {
  if (!cachedDefaultService) {
    cachedDefaultService = new DealSignalBusService({
      repository: new PrismaDealSignalBusRepository(),
    });
  }
  return cachedDefaultService;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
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
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof DealSignalBusError) {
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
        issues: error.issues,
      },
      400,
    );
  }
  const message =
    error instanceof Error ? error.message : "Internal server error.";
  return jsonResponse({ error: "INTERNAL_ERROR", message }, 500);
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new DealSignalBusError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export async function handleGetDealSignalBus(
  request: Request,
  deps: DealSignalBusHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = getQuerySchema.parse({
      teamId: url.searchParams.get("teamId") ?? "",
      format: url.searchParams.get("format") ?? undefined,
    });

    await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultDealSignalBusService();
    const state = await service.listState(parsed.teamId);

    if (parsed.format === "sse") {
      const frames = [
        {
          event: "meta",
          data: {
            teamId: parsed.teamId,
            degraded: state.degraded,
            subscriptionCount: state.subscriptions.length,
            usageEventCount: state.usageEvents.length,
          },
        },
        ...state.cloudEvents.map((ev) => ({
          event: "cloudevent",
          data: ev as unknown as Record<string, unknown>,
        })),
        {
          event: "done",
          data: { ok: true },
        },
      ];
      return createSseProgressResponse(frames, 200);
    }

    if (parsed.format === "cloudevents") {
      return jsonResponse({
        teamId: parsed.teamId,
        degraded: state.degraded,
        events: state.cloudEvents,
      });
    }

    return jsonResponse(state, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostDealSignalBus(
  request: Request,
  deps: DealSignalBusHandlerDeps = {},
): Promise<Response> {
  try {
    const raw = await parseJsonBody(request);
    const headerIdem = request.headers.get("idempotency-key")?.trim();
    const parsed = createBodySchema.parse(raw);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultDealSignalBusService();
    const result = await service.createSubscription({
      teamId: auth.teamId,
      actorId: auth.userId,
      targetUrl: parsed.targetUrl,
      workflowBusTarget: parsed.workflowBusTarget,
      minDwellSeconds: parsed.minDwellSeconds,
      maxRetries: parsed.maxRetries,
      signalFilterJson: parsed.signalFilterJson,
      idempotencyKey: parsed.idempotencyKey ?? headerIdem,
    });

    return jsonResponse(result, result.deduplicated ? 200 : 201);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatchDealSignalBus(
  request: Request,
  deps: DealSignalBusHandlerDeps = {},
): Promise<Response> {
  try {
    const raw = await parseJsonBody(request);
    const headerIdem = request.headers.get("idempotency-key")?.trim();
    const parsed = patchBodySchema.parse(raw);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultDealSignalBusService();

    if (parsed.action === "dispatch" || parsed.signal) {
      if (!parsed.signal) {
        throw new DealSignalBusError(
          400,
          "MISSING_SIGNAL_PAYLOAD",
          "signal payload is required when dispatching a deal signal.",
        );
      }
      const dispatched = await service.dispatchSignal({
        teamId: auth.teamId,
        actorId: auth.userId,
        id: parsed.id,
        version: parsed.version,
        signal: parsed.signal,
        simulateFailure: parsed.simulateFailure,
        failureReason: parsed.failureReason,
        idempotencyKey: parsed.idempotencyKey ?? headerIdem,
      });
      return jsonResponse(dispatched, 200);
    }

    const updated = await service.updateSubscription({
      teamId: auth.teamId,
      actorId: auth.userId,
      id: parsed.id,
      version: parsed.version,
      targetUrl: parsed.targetUrl,
      workflowBusTarget: parsed.workflowBusTarget,
      status: parsed.status,
      minDwellSeconds: parsed.minDwellSeconds,
      maxRetries: parsed.maxRetries,
      signalFilterJson: parsed.signalFilterJson,
      idempotencyKey: parsed.idempotencyKey ?? headerIdem,
    });
    return jsonResponse(updated, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteDealSignalBus(
  request: Request,
  deps: DealSignalBusHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const queryTeamId = url.searchParams.get("teamId");
    const queryId = url.searchParams.get("id");
    const queryVersion = url.searchParams.get("version");

    const raw =
      queryTeamId && queryId
        ? {
            teamId: queryTeamId,
            id: queryId,
            version: queryVersion ? Number(queryVersion) : undefined,
          }
        : await parseJsonBody(request);

    const parsed = deleteBodySchema.parse(raw);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultDealSignalBusService();
    const result = await service.deleteSubscription({
      teamId: auth.teamId,
      actorId: auth.userId,
      id: parsed.id,
      version: parsed.version,
    });

    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
