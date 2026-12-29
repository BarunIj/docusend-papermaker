import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createDeploymentReleaseSchema,
  deleteDeploymentReleaseSchema,
  listDeploymentReleasesQuerySchema,
  updateDeploymentReleaseSchema,
} from "@/lib/sovereign-deploy/schema";
import { SovereignDeployService } from "@/lib/sovereign-deploy/service";
import { FEATURE_ID, SovereignDeployError } from "@/lib/sovereign-deploy/types";

export interface SovereignDeployHandlerDeps {
  service?: SovereignDeployService;
  authDeps?: Partial<AuthDependencies>;
}

const defaultService = new SovereignDeployService();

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

function handleError(err: unknown): Response {
  if (err instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: err.code,
        message: err.message,
        featureId: FEATURE_ID,
      },
      err.httpStatus,
    );
  }
  if (err instanceof SovereignDeployError) {
    const extraHeaders: Record<string, string> = {};
    if (err.retryAfterSec !== undefined) {
      extraHeaders["retry-after"] = String(err.retryAfterSec);
    }
    return jsonResponse(
      {
        error: err.code,
        message: err.message,
        featureId: FEATURE_ID,
      },
      err.httpStatus,
      extraHeaders,
    );
  }
  if (err instanceof EnvConfigError) {
    return jsonResponse(
      {
        error: err.code,
        message: err.message,
        featureId: FEATURE_ID,
      },
      err.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_ERROR",
      message: "An unexpected error occurred.",
      featureId: FEATURE_ID,
    },
    500,
  );
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new SovereignDeployError(
        400,
        "INVALID_JSON_BODY",
        "Request body must be a JSON object.",
      );
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof SovereignDeployError) throw err;
    throw new SovereignDeployError(
      400,
      "INVALID_JSON_BODY",
      "Malformed JSON request body.",
    );
  }
}

function resolveTeamId(url: URL, bodyTeamId?: unknown): string {
  const queryTeamId = url.searchParams.get("teamId")?.trim() ?? "";
  const parsedBodyTeamId =
    typeof bodyTeamId === "string" ? bodyTeamId.trim() : "";

  if (queryTeamId && parsedBodyTeamId && queryTeamId !== parsedBodyTeamId) {
    throw new AuthGuardError(
      403,
      "TEAM_ID_MISMATCH",
      "Forbidden: query teamId does not match body teamId.",
    );
  }

  return parsedBodyTeamId || queryTeamId;
}

export async function handleGet(
  request: Request,
  deps: SovereignDeployHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsedQuery = listDeploymentReleasesQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      releaseTag: url.searchParams.get("releaseTag") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });

    if (!parsedQuery.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid query parameters.",
          issues: parsedQuery.error.issues,
          featureId: FEATURE_ID,
        },
        400,
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId: parsedQuery.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultService;
    const records = await service.listReleases(auth.teamId, {
      releaseTag: parsedQuery.data.releaseTag,
      status: parsedQuery.data.status,
      limit: parsedQuery.data.limit,
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        teamId: auth.teamId,
        data: records,
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handlePost(
  request: Request,
  deps: SovereignDeployHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = await parseJsonBody(request);
    const teamId = resolveTeamId(url, body.teamId);

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const headerIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() ?? undefined;
    const parsedBody = createDeploymentReleaseSchema.safeParse({
      ...body,
      idempotencyKey: body.idempotencyKey ?? headerIdempotencyKey,
    });

    if (!parsedBody.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid request payload.",
          issues: parsedBody.error.issues,
          featureId: FEATURE_ID,
        },
        400,
      );
    }

    const service = deps.service ?? defaultService;
    const result = await service.createRelease(
      auth.teamId,
      auth.userId,
      parsedBody.data,
    );

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        deduplicated: result.deduplicated,
        reconciliation: result.reconciliation,
        data: result.record,
        event: result.event,
      },
      result.deduplicated ? 200 : 201,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handlePatch(
  request: Request,
  deps: SovereignDeployHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const body = await parseJsonBody(request);
    const teamId = resolveTeamId(url, body.teamId);

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const parsedBody = updateDeploymentReleaseSchema.safeParse(body);
    if (!parsedBody.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          message: "Invalid update payload.",
          issues: parsedBody.error.issues,
          featureId: FEATURE_ID,
        },
        400,
      );
    }

    const service = deps.service ?? defaultService;
    const result = await service.updateRelease(auth.teamId, parsedBody.data);

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        reconciliation: result.reconciliation,
        data: result.record,
        event: result.event,
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function handleDelete(
  request: Request,
  deps: SovereignDeployHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let body: Record<string, unknown> = {};
    const contentLength = request.headers.get("content-length");
    if (contentLength && contentLength !== "0") {
      body = await parseJsonBody(request);
    } else if (!url.searchParams.get("id")) {
      body = await parseJsonBody(request);
    }

    const teamId = resolveTeamId(url, body.teamId);
    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const parsed = deleteDeploymentReleaseSchema.safeParse({
      id: body.id ?? url.searchParams.get("id") ?? "",
      teamId: auth.teamId,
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

    const service = deps.service ?? defaultService;
    const result = await service.deleteRelease(auth.teamId, parsed.data.id);

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        deleted: result.deleted,
        event: result.event,
      },
      200,
    );
  } catch (err) {
    return handleError(err);
  }
}
