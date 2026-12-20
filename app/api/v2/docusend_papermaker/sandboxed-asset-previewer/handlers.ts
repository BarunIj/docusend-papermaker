import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createPreviewSchema,
  deletePreviewSchema,
  listPreviewsQuerySchema,
  updatePreviewStatusSchema,
} from "@/lib/sandboxed-asset-previewer/schema";
import { SandboxedAssetPreviewService } from "@/lib/sandboxed-asset-previewer/service";
import { PreviewServiceError } from "@/lib/sandboxed-asset-previewer/types";

export interface SandboxedPreviewHandlerDeps {
  service?: SandboxedAssetPreviewService;
  authDeps?: Partial<AuthDependencies>;
}

const defaultService = new SandboxedAssetPreviewService();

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

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
    );
  }
  if (error instanceof PreviewServiceError) {
    const extra = error.retryAfterSec
      ? { "retry-after": String(error.retryAfterSec) }
      : undefined;
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
      extra,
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
      error: "Internal server error while handling sandboxed asset preview.",
      code: "INTERNAL_ERROR",
    },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new PreviewServiceError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export async function handleGetPreviews(
  request: Request,
  deps: SandboxedPreviewHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const rawQuery = {
      teamId: url.searchParams.get("teamId") ?? "",
      assetId: url.searchParams.get("assetId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      assetKind: url.searchParams.get("assetKind") ?? undefined,
    };

    const parsed = listPreviewsQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid query parameters.",
          code: "VALIDATION_ERROR",
          details: parsed.error.flatten(),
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
    const previews = await service.listPreviews(parsed.data.teamId, {
      assetId: parsed.data.assetId,
      status: parsed.data.status,
      assetKind: parsed.data.assetKind,
    });

    return jsonResponse({ previews }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostPreview(
  request: Request,
  deps: SandboxedPreviewHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = createPreviewSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid request payload.",
          code: "VALIDATION_ERROR",
          details: parsed.error.flatten(),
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
    const result = await service.createPreview({
      teamId: parsed.data.teamId,
      idempotencyKey: parsed.data.idempotencyKey,
      assetId: parsed.data.assetId,
      assetKind: parsed.data.assetKind,
      sizeBytes: parsed.data.sizeBytes,
      readOnlyWatermark: parsed.data.readOnlyWatermark,
      payloadJson: parsed.data.payloadJson,
      createdByUserId: auth.userId,
    });

    return jsonResponse(
      {
        preview: result.record,
        plan: result.plan,
        idempotentReplay: result.idempotentReplay,
        event: result.event,
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatchPreview(
  request: Request,
  deps: SandboxedPreviewHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = updatePreviewStatusSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid request payload.",
          code: "VALIDATION_ERROR",
          details: parsed.error.flatten(),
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
    const result = await service.updateStatus({
      teamId: parsed.data.teamId,
      id: parsed.data.id,
      status: parsed.data.status,
      expectedVersion: parsed.data.expectedVersion,
      payloadJson: parsed.data.payloadJson,
    });

    return jsonResponse(
      {
        preview: result.record,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeletePreview(
  request: Request,
  deps: SandboxedPreviewHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const rawInput = {
      teamId: url.searchParams.get("teamId") ?? "",
      id: url.searchParams.get("id") ?? "",
    };

    const parsed = deletePreviewSchema.safeParse(rawInput);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid query parameters.",
          code: "VALIDATION_ERROR",
          details: parsed.error.flatten(),
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const result = await service.deletePreview({
      teamId: parsed.data.teamId,
      id: parsed.data.id,
    });

    return jsonResponse(
      {
        deleted: result.deleted,
        id: result.id,
        teamId: result.teamId,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}
