import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createStoragePartitionSchema,
  createStoragePartitionsService,
  deleteStoragePartitionSchema,
  listStoragePartitionsQuerySchema,
  patchStoragePartitionSchema,
  STORAGE_PARTITIONS_FEATURE_ID,
  StoragePartitionError,
  type StoragePartitionsService,
} from "@/lib/storage-partitions";

export interface StoragePartitionsHandlerDeps {
  service?: StoragePartitionsService;
  authDeps?: Partial<AuthDependencies>;
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return ((
    body: unknown,
    init?: { status?: number; headers?: Record<string, string> },
  ) =>
    new Response(JSON.stringify(body), {
      status: init?.status ?? 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        ...(init?.headers ?? {}),
      },
    }))(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...(extraHeaders ?? {}),
    },
  });
}

function handleRouteError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        featureId: STORAGE_PARTITIONS_FEATURE_ID,
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }

  if (error instanceof StoragePartitionError) {
    const extraHeaders: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      extraHeaders["Retry-After"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      {
        featureId: STORAGE_PARTITIONS_FEATURE_ID,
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
      {
        featureId: STORAGE_PARTITIONS_FEATURE_ID,
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }

  return jsonResponse(
    {
      featureId: STORAGE_PARTITIONS_FEATURE_ID,
      error: "INTERNAL_SERVER_ERROR",
      message:
        "An unexpected error occurred while processing storage partitions.",
    },
    500,
  );
}

async function readJsonBody(
  request: Request,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false }> {
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

export function createStoragePartitionsRouteHandlers(
  deps: StoragePartitionsHandlerDeps = {},
) {
  const service = deps.service ?? createStoragePartitionsService();
  const authDeps = deps.authDeps;

  async function GET(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const rawQuery = {
        teamId: url.searchParams.get("teamId") ?? "",
        status: url.searchParams.get("status") ?? undefined,
        storageTier: url.searchParams.get("storageTier") ?? undefined,
        partitionKey: url.searchParams.get("partitionKey") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
      };

      const parsed = listStoragePartitionsQuerySchema.safeParse(rawQuery);
      if (!parsed.success) {
        return jsonResponse(
          {
            featureId: STORAGE_PARTITIONS_FEATURE_ID,
            error: "VALIDATION_ERROR",
            message: "Invalid query parameters.",
            issues: parsed.error.flatten(),
          },
          400,
        );
      }

      const actor = await requireTeamAuth({
        request,
        teamId: parsed.data.teamId,
        allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
        deps: authDeps,
      });

      const result = await service.listPartitions(actor, parsed.data);
      return jsonResponse({ ...result }, 200);
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const bodyResult = await readJsonBody(request);
      if (!bodyResult.ok) {
        return jsonResponse(
          {
            featureId: STORAGE_PARTITIONS_FEATURE_ID,
            error: "INVALID_JSON",
            message: "Request body must be a valid JSON object.",
          },
          400,
        );
      }

      const parsed = createStoragePartitionSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return jsonResponse(
          {
            featureId: STORAGE_PARTITIONS_FEATURE_ID,
            error: "VALIDATION_ERROR",
            message: "Invalid storage partition payload.",
            issues: parsed.error.flatten(),
          },
          400,
        );
      }

      const actor = await requireTeamAuth({
        request,
        teamId: parsed.data.teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: authDeps,
      });

      const result = await service.createPartition(actor, parsed.data);
      return jsonResponse({ ...result }, result.deduplicated ? 200 : 201);
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    try {
      const bodyResult = await readJsonBody(request);
      if (!bodyResult.ok) {
        return jsonResponse(
          {
            featureId: STORAGE_PARTITIONS_FEATURE_ID,
            error: "INVALID_JSON",
            message: "Request body must be a valid JSON object.",
          },
          400,
        );
      }

      const parsed = patchStoragePartitionSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return jsonResponse(
          {
            featureId: STORAGE_PARTITIONS_FEATURE_ID,
            error: "VALIDATION_ERROR",
            message: "Invalid storage partition patch payload.",
            issues: parsed.error.flatten(),
          },
          400,
        );
      }

      const actor = await requireTeamAuth({
        request,
        teamId: parsed.data.teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: authDeps,
      });

      const result = await service.updatePartition(actor, parsed.data);
      return jsonResponse({ ...result }, 200);
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      let rawInput: Record<string, unknown> = {
        teamId: url.searchParams.get("teamId") ?? "",
        id: url.searchParams.get("id") ?? "",
        expectedVersion: url.searchParams.get("expectedVersion") ?? undefined,
      };

      if (!rawInput.teamId || !rawInput.id) {
        const bodyResult = await readJsonBody(request);
        if (bodyResult.ok) {
          rawInput = {
            teamId: bodyResult.data.teamId ?? rawInput.teamId,
            id: bodyResult.data.id ?? rawInput.id,
            expectedVersion:
              bodyResult.data.expectedVersion ?? rawInput.expectedVersion,
          };
        }
      }

      const parsed = deleteStoragePartitionSchema.safeParse(rawInput);
      if (!parsed.success) {
        return jsonResponse(
          {
            featureId: STORAGE_PARTITIONS_FEATURE_ID,
            error: "VALIDATION_ERROR",
            message: "Invalid storage partition delete parameters.",
            issues: parsed.error.flatten(),
          },
          400,
        );
      }

      const actor = await requireTeamAuth({
        request,
        teamId: parsed.data.teamId,
        allowedRoles: ["ADMIN"],
        deps: authDeps,
      });

      const result = await service.deletePartition(actor, parsed.data);
      return jsonResponse({ ...result }, 200);
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}
