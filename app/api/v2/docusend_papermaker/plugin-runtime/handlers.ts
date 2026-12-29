import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import { PrismaPluginRuntimeRepository } from "@/lib/plugin-runtime/repository";
import { PluginRuntimeService } from "@/lib/plugin-runtime/service";
import {
  EXTENSION_STATUSES,
  PluginRuntimeError,
  type ExtensionStatus,
} from "@/lib/plugin-runtime/types";

export interface PluginRuntimeHandlerDeps {
  service?: PluginRuntimeService;
  authDeps?: Partial<AuthDependencies>;
}

const defaultRepository = new PrismaPluginRuntimeRepository();
const defaultService = new PluginRuntimeService({
  repository: defaultRepository,
});

function jsonResponse(
  body: unknown,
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

function errorResponse(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (error instanceof PluginRuntimeError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      error.httpStatus,
      extraHeaders,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred in the plugin runtime.",
      },
    },
    500,
  );
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new PluginRuntimeError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PluginRuntimeError(
      400,
      "INVALID_JSON",
      "Request body must be a JSON object.",
    );
  }
  return raw as Record<string, unknown>;
}

export async function handleGet(
  request: Request,
  deps?: PluginRuntimeHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId")?.trim() ?? "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? defaultService;
    const id = url.searchParams.get("id")?.trim();
    if (id) {
      const record = await service.getExtension(auth.teamId, id);
      return jsonResponse({ data: record }, 200);
    }

    const pluginKey = url.searchParams.get("pluginKey")?.trim() || undefined;
    const rawStatus = url.searchParams.get("status")?.trim();
    let status: ExtensionStatus | undefined;
    if (rawStatus) {
      if (!EXTENSION_STATUSES.includes(rawStatus as ExtensionStatus)) {
        throw new PluginRuntimeError(
          400,
          "INVALID_STATUS",
          `Invalid status filter "${rawStatus}". Allowed: ${EXTENSION_STATUSES.join(", ")}.`,
        );
      }
      status = rawStatus as ExtensionStatus;
    }

    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
    if (limit !== undefined && (Number.isNaN(limit) || limit < 1)) {
      throw new PluginRuntimeError(
        400,
        "INVALID_LIMIT",
        "Query parameter 'limit' must be a positive integer.",
      );
    }

    const items = await service.listExtensions({
      teamId: auth.teamId,
      pluginKey,
      status,
      limit,
    });
    return jsonResponse({ data: items, count: items.length }, 200);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function handlePost(
  request: Request,
  deps?: PluginRuntimeHandlerDeps,
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const teamId = typeof body.teamId === "string" ? body.teamId.trim() : "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? defaultService;
    const result = await service.installExtension(auth.userId, {
      teamId: auth.teamId,
      idempotencyKey: body.idempotencyKey as string,
      pluginKey: body.pluginKey as string,
      hookPoint: body.hookPoint as string,
      capabilities: body.capabilities as string[],
      coldStartMs: body.coldStartMs as number | undefined,
      payload: body.payload as Record<string, unknown> | undefined,
    });

    return jsonResponse(
      {
        data: result.record,
        event: result.event,
        idempotentReplay: result.idempotentReplay,
        coldStartSlaBreached: result.coldStartSlaBreached,
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function handlePatch(
  request: Request,
  deps?: PluginRuntimeHandlerDeps,
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const teamId = typeof body.teamId === "string" ? body.teamId.trim() : "";
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? defaultService;
    const result = await service.updateExtension(auth.userId, {
      teamId: auth.teamId,
      id: body.id as string,
      expectedVersion: body.expectedVersion as number,
      hookPoint: body.hookPoint as string | undefined,
      capabilities: body.capabilities as string[] | undefined,
      coldStartMs: body.coldStartMs as number | undefined,
      status: body.status as ExtensionStatus | undefined,
      payload: body.payload as Record<string, unknown> | undefined,
    });

    return jsonResponse(
      {
        data: result.record,
        event: result.event,
        coldStartSlaBreached: result.coldStartSlaBreached,
      },
      200,
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function handleDelete(
  request: Request,
  deps?: PluginRuntimeHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let teamId = url.searchParams.get("teamId")?.trim() ?? "";
    let id = url.searchParams.get("id")?.trim() ?? "";

    if (!teamId || !id) {
      try {
        const body = (await request.json()) as Record<string, unknown>;
        if (!teamId && typeof body?.teamId === "string") {
          teamId = body.teamId.trim();
        }
        if (!id && typeof body?.id === "string") {
          id = body.id.trim();
        }
      } catch {
        // Fall through to auth/validation errors when body is absent or invalid.
      }
    }

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? defaultService;
    const result = await service.deleteExtension(auth.userId, {
      teamId: auth.teamId,
      id,
    });

    return jsonResponse(
      {
        data: { deleted: result.deleted, id: result.id, teamId: result.teamId },
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return errorResponse(error);
  }
}
