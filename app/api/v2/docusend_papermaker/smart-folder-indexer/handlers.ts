import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  FEATURE_ID,
  SmartFolderIndexerError,
  SmartFolderIndexerService,
  createIndexBatchSchema,
  deleteIndexBatchQuerySchema,
  listIndexBatchesQuerySchema,
  updateIndexBatchSchema,
} from "@/lib/smart-folder-indexer";

export interface SmartFolderIndexerHandlerDeps {
  service?: SmartFolderIndexerService;
  authDeps?: Partial<AuthDependencies>;
}

const defaultService = new SmartFolderIndexerService();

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
      { error: error.code, message: error.message, featureId: FEATURE_ID },
      error.httpStatus,
    );
  }
  if (error instanceof SmartFolderIndexerError) {
    const extra: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      extra["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      { error: error.code, message: error.message, featureId: FEATURE_ID },
      error.httpStatus,
      extra,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: error.code, message: error.message, featureId: FEATURE_ID },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_ERROR",
      message: "Unexpected error processing smart folder indexer request.",
      featureId: FEATURE_ID,
    },
    500,
  );
}

async function readJsonBody(request: Request): Promise<unknown | null> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export async function handleGet(
  request: Request,
  deps: SmartFolderIndexerHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listIndexBatchesQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      dataroomId: url.searchParams.get("dataroomId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid query parameters.",
          issues: parsed.error.issues,
          featureId: FEATURE_ID,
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
    const batches = await service.listBatches({
      teamId: auth.teamId,
      dataroomId: parsed.data.dataroomId,
      status: parsed.data.status,
      limit: parsed.data.limit,
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        data: batches,
        degraded: batches.some((b) => b.status === "DEGRADED"),
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: SmartFolderIndexerHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await readJsonBody(request);
    if (rawBody === null) {
      return jsonResponse(
        {
          error: "INVALID_JSON",
          message: "Request body must be valid JSON.",
          featureId: FEATURE_ID,
        },
        400,
      );
    }

    const parsed = createIndexBatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid request payload.",
          issues: parsed.error.issues,
          featureId: FEATURE_ID,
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
    const result = await service.createBatch({
      teamId: auth.teamId,
      idempotencyKey: parsed.data.idempotencyKey,
      dataroomId: parsed.data.dataroomId,
      files: parsed.data.files,
      processingSecs: parsed.data.processingSecs,
      createdByUserId: auth.userId,
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        data: result.record,
        deduplicated: result.deduplicated,
        degraded: result.record.status === "DEGRADED",
      },
      result.deduplicated ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps: SmartFolderIndexerHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await readJsonBody(request);
    if (rawBody === null) {
      return jsonResponse(
        {
          error: "INVALID_JSON",
          message: "Request body must be valid JSON.",
          featureId: FEATURE_ID,
        },
        400,
      );
    }

    const parsed = updateIndexBatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid update payload.",
          issues: parsed.error.issues,
          featureId: FEATURE_ID,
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
    const updated = await service.updateBatchStatus({
      teamId: auth.teamId,
      id: parsed.data.id,
      status: parsed.data.status,
      expectedVersion: parsed.data.expectedVersion,
      note: parsed.data.note,
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        data: updated,
        degraded: updated.status === "DEGRADED",
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps: SmartFolderIndexerHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = deleteIndexBatchQuerySchema.safeParse({
      id: url.searchParams.get("id") ?? "",
      teamId: url.searchParams.get("teamId") ?? "",
    });
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid delete parameters.",
          issues: parsed.error.issues,
          featureId: FEATURE_ID,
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
    const result = await service.deleteBatch(auth.teamId, parsed.data.id);

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        deleted: result.deleted,
        id: parsed.data.id,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}
