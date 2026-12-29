import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  defaultDesktopSyncService,
  DESKTOP_SYNC_FEATURE_ID,
  DesktopSyncError,
  type DesktopSyncService,
} from "@/lib/desktop-sync";

export interface DesktopSyncHandlerDeps {
  service?: DesktopSyncService;
  authDeps?: Partial<AuthDependencies>;
}

const BASE_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-feature-id": DESKTOP_SYNC_FEATURE_ID,
};

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...BASE_HEADERS,
      ...(extraHeaders ?? {}),
    },
  });
}

function handleError(err: unknown): Response {
  if (err instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: {
          code: err.code,
          message: err.message,
        },
      },
      err.httpStatus,
    );
  }
  if (err instanceof DesktopSyncError) {
    const extraHeaders: Record<string, string> = {};
    if (
      err.httpStatus === 429 &&
      err.details &&
      typeof err.details.retryAfterSec === "number"
    ) {
      extraHeaders["retry-after"] = String(err.details.retryAfterSec);
    }
    return jsonResponse(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
      err.httpStatus,
      extraHeaders,
    );
  }
  if (err instanceof EnvConfigError) {
    return jsonResponse(
      {
        error: {
          code: err.code,
          message: err.message,
        },
      },
      err.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
      },
    },
    500,
  );
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new DesktopSyncError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new DesktopSyncError(
      400,
      "INVALID_BODY",
      "Request body must be a JSON object.",
    );
  }
  return parsed as Record<string, unknown>;
}

export async function handleGetDesktopSync(
  request: Request,
  deps: DesktopSyncHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId")?.trim() ?? "";
    const deviceId = url.searchParams.get("deviceId")?.trim() || undefined;
    const statusParam = url.searchParams.get("status")?.trim() || undefined;
    const limitParam = url.searchParams.get("limit")?.trim() || undefined;

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultDesktopSyncService;
    const items = await service.listStates(
      {
        teamId: auth.teamId,
        deviceId,
        status: statusParam as
          "SYNCED" | "PENDING_RECONCILE" | "CONFLICT" | "DEGRADED" | undefined,
        limit: limitParam ? Number(limitParam) : undefined,
      },
      auth.teamId,
    );

    return jsonResponse(
      {
        featureId: DESKTOP_SYNC_FEATURE_ID,
        teamId: auth.teamId,
        count: items.length,
        items,
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handlePostDesktopSync(
  request: Request,
  deps: DesktopSyncHandlerDeps = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const teamId = typeof body.teamId === "string" ? body.teamId.trim() : "";

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultDesktopSyncService;
    const result = await service.createState(
      {
        teamId: auth.teamId,
        idempotencyKey:
          typeof body.idempotencyKey === "string" ? body.idempotencyKey : "",
        deviceId: typeof body.deviceId === "string" ? body.deviceId : "",
        lastSeq: typeof body.lastSeq === "number" ? body.lastSeq : 0,
        pendingOps: Array.isArray(body.pendingOps)
          ? (body.pendingOps as never[])
          : [],
        airGappedMode:
          typeof body.airGappedMode === "boolean" ? body.airGappedMode : false,
        status:
          typeof body.status === "string"
            ? (body.status as
                "SYNCED" | "PENDING_RECONCILE" | "CONFLICT" | "DEGRADED")
            : undefined,
        payload:
          body.payload &&
          typeof body.payload === "object" &&
          !Array.isArray(body.payload)
            ? (body.payload as Record<string, unknown>)
            : {},
      },
      auth.userId,
      auth.teamId,
    );

    return jsonResponse(
      {
        featureId: DESKTOP_SYNC_FEATURE_ID,
        deduplicated: result.deduplicated,
        item: result.record,
        reconciliation: result.reconciliation ?? null,
        event: result.event,
      },
      result.deduplicated ? 200 : 201,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handlePatchDesktopSync(
  request: Request,
  deps: DesktopSyncHandlerDeps = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const teamId = typeof body.teamId === "string" ? body.teamId.trim() : "";

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultDesktopSyncService;
    const result = await service.updateState(
      {
        teamId: auth.teamId,
        id: typeof body.id === "string" ? body.id : "",
        expectedVersion:
          typeof body.expectedVersion === "number"
            ? body.expectedVersion
            : Number.NaN,
        lastSeq: typeof body.lastSeq === "number" ? body.lastSeq : undefined,
        pendingOps: Array.isArray(body.pendingOps)
          ? (body.pendingOps as never[])
          : undefined,
        airGappedMode:
          typeof body.airGappedMode === "boolean"
            ? body.airGappedMode
            : undefined,
        status:
          typeof body.status === "string"
            ? (body.status as
                "SYNCED" | "PENDING_RECONCILE" | "CONFLICT" | "DEGRADED")
            : undefined,
        payload:
          body.payload &&
          typeof body.payload === "object" &&
          !Array.isArray(body.payload)
            ? (body.payload as Record<string, unknown>)
            : undefined,
      },
      auth.userId,
      auth.teamId,
    );

    return jsonResponse(
      {
        featureId: DESKTOP_SYNC_FEATURE_ID,
        item: result.record,
        reconciliation: result.reconciliation ?? null,
        event: result.event,
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handleDeleteDesktopSync(
  request: Request,
  deps: DesktopSyncHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let teamId = url.searchParams.get("teamId")?.trim() ?? "";
    let id = url.searchParams.get("id")?.trim() ?? "";

    if (!teamId || !id) {
      const contentType = request.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const body = await parseJsonBody(request);
        if (!teamId && typeof body.teamId === "string") {
          teamId = body.teamId.trim();
        }
        if (!id && typeof body.id === "string") {
          id = body.id.trim();
        }
      }
    }

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultDesktopSyncService;
    const result = await service.deleteState(
      {
        teamId: auth.teamId,
        id,
      },
      auth.userId,
      auth.teamId,
    );

    return jsonResponse(
      {
        featureId: DESKTOP_SYNC_FEATURE_ID,
        deletedId: result.deletedId,
        teamId: result.teamId,
        event: result.event,
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}
