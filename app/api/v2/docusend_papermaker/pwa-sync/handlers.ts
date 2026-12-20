import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  PrismaPwaSyncRepository,
  PwaSyncError,
  PwaSyncService,
  createMobileSyncCursorSchema,
  deleteMobileSyncCursorSchema,
  listMobileSyncCursorsQuerySchema,
  updateMobileSyncCursorSchema,
} from "@/lib/pwa-sync";

export interface PwaSyncHandlerDeps {
  service?: PwaSyncService;
  authDeps?: Partial<AuthDependencies>;
}

const defaultService = new PwaSyncService({
  repository: new PrismaPwaSyncRepository(),
});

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

function errorResponse(err: unknown): Response {
  if (err instanceof AuthGuardError) {
    return jsonResponse(
      { error: { code: err.code, message: err.message } },
      err.httpStatus,
    );
  }
  if (err instanceof PwaSyncError) {
    const extraHeaders =
      err.httpStatus === 429 && typeof err.details?.retryAfterSec === "number"
        ? { "retry-after": String(err.details.retryAfterSec) }
        : undefined;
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
      { error: { code: err.code, message: err.message } },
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

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new PwaSyncError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export async function handleGet(
  request: Request,
  deps: PwaSyncHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listMobileSyncCursorsQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      deviceId: url.searchParams.get("deviceId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid query parameters.",
            details: parsed.error.flatten(),
          },
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const cursors = await service.listCursors(parsed.data);
    return jsonResponse({ data: cursors, count: cursors.length }, 200);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handlePost(
  request: Request,
  deps: PwaSyncHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = createMobileSyncCursorSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid request payload.",
            details: parsed.error.flatten(),
          },
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const result = await service.createCursor(parsed.data, auth.userId);
    return jsonResponse(
      {
        data: result.record,
        sla: result.sla,
        idempotentReplay: result.idempotentReplay,
        event: result.event,
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handlePatch(
  request: Request,
  deps: PwaSyncHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = updateMobileSyncCursorSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid update payload.",
            details: parsed.error.flatten(),
          },
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const result = await service.updateCursor(parsed.data, auth.userId);
    return jsonResponse(
      {
        data: result.record,
        sla: result.sla,
        event: result.event,
      },
      200,
    );
  } catch (err) {
    return errorResponse(err);
  }
}

export async function handleDelete(
  request: Request,
  deps: PwaSyncHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let rawInput: Record<string, unknown> = {};
    const queryId = url.searchParams.get("id");
    const queryTeamId = url.searchParams.get("teamId");

    if (queryId || queryTeamId) {
      rawInput = { id: queryId ?? "", teamId: queryTeamId ?? "" };
    } else {
      const body = await parseJsonBody(request);
      if (body && typeof body === "object" && !Array.isArray(body)) {
        rawInput = body as Record<string, unknown>;
      }
    }

    const parsed = deleteMobileSyncCursorSchema.safeParse(rawInput);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid delete parameters.",
            details: parsed.error.flatten(),
          },
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const result = await service.deleteCursor(
      parsed.data.id,
      parsed.data.teamId,
      auth.userId,
    );
    return jsonResponse(
      {
        deleted: result.deleted,
        id: result.id,
        teamId: result.teamId,
        event: result.event,
      },
      200,
    );
  } catch (err) {
    return errorResponse(err);
  }
}
