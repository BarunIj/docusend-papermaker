import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import {
  createSseProgressResponse,
  EnvConfigError,
} from "@/lib/api/v2/docusend-env";
import { PrismaTelemetrySloRepository } from "@/lib/telemetry-slo/repository";
import {
  createTelemetrySloSchema,
  deleteTelemetrySloQuerySchema,
  listTelemetrySloQuerySchema,
  parseTelemetrySchema,
  patchTelemetrySloSchema,
} from "@/lib/telemetry-slo/schema";
import { TelemetrySloService } from "@/lib/telemetry-slo/service";
import { TelemetrySloError } from "@/lib/telemetry-slo/types";

let defaultService: TelemetrySloService | null = null;

function getDefaultService(): TelemetrySloService {
  if (!defaultService) {
    defaultService = new TelemetrySloService(
      new PrismaTelemetrySloRepository(),
    );
  }
  return defaultService;
}

function jsonNoStore(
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

function wantsSse(request: Request, url: URL): boolean {
  return (
    (request.headers.get("accept") ?? "")
      .toLowerCase()
      .includes("text/event-stream") ||
    url.searchParams.get("stream") === "true"
  );
}

function mapError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonNoStore(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (error instanceof TelemetrySloError) {
    return jsonNoStore(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      error.httpStatus,
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonNoStore(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  return jsonNoStore(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected telemetry SLO error.",
      },
    },
    500,
  );
}

export interface TelemetrySloHandlerDeps {
  authDeps?: Partial<AuthDependencies>;
  service?: TelemetrySloService;
}

export async function handleGetTelemetrySlo(
  request: Request,
  deps?: TelemetrySloHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId") ?? "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });
    const query = parseTelemetrySchema(listTelemetrySloQuerySchema, {
      serviceName: url.searchParams.get("serviceName") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    const service = deps?.service ?? getDefaultService();
    const items = await service.listWindows({
      teamId: auth.teamId,
      serviceName: query.serviceName,
      limit: query.limit,
    });
    return jsonNoStore({ data: items, count: items.length }, 200);
  } catch (error) {
    return mapError(error);
  }
}

export async function handlePostTelemetrySlo(
  request: Request,
  deps?: TelemetrySloHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId") ?? "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      throw new TelemetrySloError(
        400,
        "VALIDATION_ERROR",
        "Body must be valid JSON.",
      );
    }
    const parsed = parseTelemetrySchema(createTelemetrySloSchema, raw);
    const service = deps?.service ?? getDefaultService();
    const idempotencyHeader =
      request.headers.get("idempotency-key") ?? undefined;
    const result = await service.ingestWindow({
      teamId: auth.teamId,
      actorUserId: auth.userId,
      serviceName: parsed.serviceName,
      windowMinutes: parsed.windowMinutes,
      sloTargetPct: parsed.sloTargetPct,
      headSampleRate: parsed.headSampleRate,
      highLatencyThresholdMs: parsed.highLatencyThresholdMs,
      idempotencyKey: parsed.idempotencyKey ?? idempotencyHeader,
      traces: parsed.traces,
      simulateProviderFailure: parsed.simulateProviderFailure,
    });

    if (wantsSse(request, url)) {
      return createSseProgressResponse(
        [
          {
            event: "progress",
            data: {
              stage: "ADAPTIVE_SAMPLING_COMPLETE",
              sampledTraces: result.record.sampledTraces,
              errorTraces: result.record.errorTraces,
            },
          },
          {
            event: "completed",
            data: {
              data: result.record,
              cloudEvent: result.cloudEvent,
              idempotentReplay: result.idempotentReplay,
            },
          },
        ],
        result.idempotentReplay ? 200 : 201,
      );
    }

    return jsonNoStore(
      {
        data: result.record,
        cloudEvent: result.cloudEvent,
        idempotentReplay: result.idempotentReplay,
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (error) {
    return mapError(error);
  }
}

export async function handlePatchTelemetrySlo(
  request: Request,
  deps?: TelemetrySloHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId") ?? "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      throw new TelemetrySloError(
        400,
        "VALIDATION_ERROR",
        "Body must be valid JSON.",
      );
    }
    const parsed = parseTelemetrySchema(patchTelemetrySloSchema, raw);
    const service = deps?.service ?? getDefaultService();
    const result = await service.updateWindow({
      teamId: auth.teamId,
      id: parsed.id,
      expectedVersion: parsed.expectedVersion,
      status: parsed.status,
      operatorNote: parsed.operatorNote,
    });
    return jsonNoStore(
      { data: result.record, cloudEvent: result.cloudEvent },
      200,
    );
  } catch (error) {
    return mapError(error);
  }
}

export async function handleDeleteTelemetrySlo(
  request: Request,
  deps?: TelemetrySloHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId") ?? "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN"],
      deps: deps?.authDeps,
    });
    const parsed = parseTelemetrySchema(deleteTelemetrySloQuerySchema, {
      id: url.searchParams.get("id") ?? "",
    });
    const service = deps?.service ?? getDefaultService();
    await service.deleteWindow(auth.teamId, parsed.id);
    return jsonNoStore({ deleted: true, id: parsed.id }, 200);
  } catch (error) {
    return mapError(error);
  }
}
