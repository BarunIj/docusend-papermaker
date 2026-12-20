import { ZodError } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createForensicWatermarkGridSchema,
  defaultForensicWatermarkGridService,
  deleteForensicWatermarkGridSchema,
  ForensicWatermarkGridError,
  listForensicWatermarkGridsQuerySchema,
  updateForensicWatermarkGridSchema,
  type ForensicWatermarkGridService,
} from "@/lib/forensic-watermark-grid";

export interface ForensicWatermarkGridHandlerDeps {
  service?: ForensicWatermarkGridService;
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

function handleRouteError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
    );
  }
  if (error instanceof ZodError) {
    return jsonResponse(
      {
        error: "Invalid request payload or query parameters.",
        code: "VALIDATION_ERROR",
        issues: error.issues,
      },
      400,
    );
  }
  if (error instanceof ForensicWatermarkGridError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
      extraHeaders,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: "Internal server error.",
      code: "INTERNAL_ERROR",
    },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ForensicWatermarkGridError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export async function handleGetForensicWatermarkGrids(
  request: Request,
  deps: ForensicWatermarkGridHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listForensicWatermarkGridsQuerySchema.parse({
      teamId: url.searchParams.get("teamId") ?? "",
      documentId: url.searchParams.get("documentId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });

    await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultForensicWatermarkGridService;
    const result = await service.list(parsed);
    return jsonResponse(
      {
        items: result.data,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function handlePostForensicWatermarkGrid(
  request: Request,
  deps: ForensicWatermarkGridHandlerDeps = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const parsed = createForensicWatermarkGridSchema.parse(body);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultForensicWatermarkGridService;
    const result = await service.create(parsed, auth.userId);
    return jsonResponse(
      {
        item: result.data,
        replayed: Boolean(result.replayed),
        degraded: Boolean(result.degraded),
        event: result.event,
      },
      result.replayed ? 200 : 201,
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function handlePatchForensicWatermarkGrid(
  request: Request,
  deps: ForensicWatermarkGridHandlerDeps = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const parsed = updateForensicWatermarkGridSchema.parse(body);

    await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultForensicWatermarkGridService;
    const result = await service.update(parsed);
    return jsonResponse(
      {
        item: result.data,
        degraded: Boolean(result.degraded),
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function handleDeleteForensicWatermarkGrid(
  request: Request,
  deps: ForensicWatermarkGridHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let rawPayload: unknown;
    const queryTeamId = url.searchParams.get("teamId");
    const queryId = url.searchParams.get("id");
    if (queryTeamId && queryId) {
      rawPayload = { teamId: queryTeamId, id: queryId };
    } else {
      rawPayload = await parseJsonBody(request);
    }

    const parsed = deleteForensicWatermarkGridSchema.parse(rawPayload);

    await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultForensicWatermarkGridService;
    const result = await service.delete(parsed);
    return jsonResponse(
      {
        deleted: result.data.deleted,
        id: result.data.id,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
