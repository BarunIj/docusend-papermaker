import { ZodError } from "zod";

import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createRegionalShardSchema,
  deleteRegionalShardSchema,
  listRegionalShardsQuerySchema,
  MULTI_REGION_FEATURE_ID,
  MultiRegionError,
  MultiRegionService,
  PrismaMultiRegionRepository,
  updateRegionalShardSchema,
} from "@/lib/multi-region";

export interface MultiRegionRouteDependencies {
  service?: MultiRegionService;
  authDeps?: Partial<AuthDependencies>;
}

const defaultService = new MultiRegionService({
  repository: new PrismaMultiRegionRepository(),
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

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
        featureId: MULTI_REGION_FEATURE_ID,
      },
      error.httpStatus,
    );
  }
  if (error instanceof ZodError) {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: error.issues,
        },
        featureId: MULTI_REGION_FEATURE_ID,
      },
      400,
    );
  }
  if (error instanceof MultiRegionError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
        featureId: MULTI_REGION_FEATURE_ID,
      },
      error.httpStatus,
      extraHeaders,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
        },
        featureId: MULTI_REGION_FEATURE_ID,
      },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred.",
      },
      featureId: MULTI_REGION_FEATURE_ID,
    },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new MultiRegionError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export async function handleGetMultiRegion(
  request: Request,
  deps?: MultiRegionRouteDependencies,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const query = listRegionalShardsQuerySchema.parse({
      teamId: url.searchParams.get("teamId") ?? "",
      homeRegion: url.searchParams.get("homeRegion") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });

    await requireTeamAuth({
      request,
      teamId: query.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? defaultService;
    const id = url.searchParams.get("id")?.trim();
    if (id) {
      const shard = await service.getShardById(query.teamId, id);
      return jsonResponse(
        {
          featureId: MULTI_REGION_FEATURE_ID,
          shard,
        },
        200,
      );
    }

    const result = await service.listShards(query);
    return jsonResponse(
      {
        featureId: MULTI_REGION_FEATURE_ID,
        shards: result.shards,
        degraded: result.degraded,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostMultiRegion(
  request: Request,
  deps?: MultiRegionRouteDependencies,
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const input = createRegionalShardSchema.parse(rawBody);

    const auth = await requireTeamAuth({
      request,
      teamId: input.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? defaultService;
    const result = await service.createShard(input, auth.userId);
    const status = result.idempotentReplay ? 200 : 201;

    return jsonResponse(
      {
        featureId: MULTI_REGION_FEATURE_ID,
        shard: result.record,
        idempotentReplay: result.idempotentReplay,
        slaCompliant: result.slaCompliant,
        event: result.event,
      },
      status,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatchMultiRegion(
  request: Request,
  deps?: MultiRegionRouteDependencies,
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const input = updateRegionalShardSchema.parse(rawBody);

    const auth = await requireTeamAuth({
      request,
      teamId: input.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? defaultService;
    const result = await service.updateShard(input, auth.userId);

    return jsonResponse(
      {
        featureId: MULTI_REGION_FEATURE_ID,
        shard: result.record,
        slaCompliant: result.slaCompliant,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteMultiRegion(
  request: Request,
  deps?: MultiRegionRouteDependencies,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let rawInput: Record<string, unknown>;
    if (url.searchParams.has("id") || url.searchParams.has("teamId")) {
      const versionParam = url.searchParams.get("expectedVersion");
      rawInput = {
        id: url.searchParams.get("id") ?? "",
        teamId: url.searchParams.get("teamId") ?? "",
        expectedVersion:
          versionParam !== null && versionParam.trim() !== ""
            ? Number(versionParam)
            : undefined,
      };
    } else {
      rawInput = (await parseJsonBody(request)) as Record<string, unknown>;
    }

    const input = deleteRegionalShardSchema.parse(rawInput);

    const auth = await requireTeamAuth({
      request,
      teamId: input.teamId,
      allowedRoles: ["ADMIN"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? defaultService;
    const result = await service.deleteShard(input, auth.userId);

    return jsonResponse(
      {
        featureId: MULTI_REGION_FEATURE_ID,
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
