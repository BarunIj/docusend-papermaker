import { ZodError } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createGraphSyncEntitySchema,
  deleteGraphSyncEntitySchema,
  listGraphSyncEntitiesQuerySchema,
  updateGraphSyncEntitySchema,
} from "@/lib/graph-rag/schema";
import {
  getDefaultGraphRagService,
  type GraphRagService,
} from "@/lib/graph-rag/service";
import { FEATURE_ID, GraphRagServiceError } from "@/lib/graph-rag/types";

export interface GraphRagHandlerDeps {
  service?: GraphRagService;
  authDeps?: Partial<AuthDependencies>;
}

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
      "x-feature-id": FEATURE_ID,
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
        featureId: FEATURE_ID,
      },
      error.httpStatus,
    );
  }

  if (error instanceof GraphRagServiceError) {
    const extraHeaders: Record<string, string> = {};
    if (
      error.httpStatus === 429 &&
      typeof error.details?.retryAfterSec === "number"
    ) {
      extraHeaders["retry-after"] = String(error.details.retryAfterSec);
    }
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
        featureId: FEATURE_ID,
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
        featureId: FEATURE_ID,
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
          issues: error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        featureId: FEATURE_ID,
      },
      400,
    );
  }

  return jsonResponse(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message:
          "An unexpected error occurred while processing GraphRAG request.",
      },
      featureId: FEATURE_ID,
    },
    500,
  );
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new GraphRagServiceError(
        400,
        "INVALID_JSON_BODY",
        "Request body must be a JSON object.",
      );
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof GraphRagServiceError) {
      throw error;
    }
    throw new GraphRagServiceError(
      400,
      "INVALID_JSON_BODY",
      "Request body must contain valid JSON.",
    );
  }
}

export async function handleGet(
  request: Request,
  deps?: GraphRagHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const rawQuery = {
      teamId: url.searchParams.get("teamId") ?? "",
      entityKey: url.searchParams.get("entityKey") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      rootNode: url.searchParams.get("rootNode") ?? undefined,
      maxHops: url.searchParams.get("maxHops") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    };

    const auth = await requireTeamAuth({
      request,
      teamId: rawQuery.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const parsed = listGraphSyncEntitiesQuerySchema.parse(rawQuery);
    const service = deps?.service ?? getDefaultGraphRagService();
    const result = await service.listEntities(auth, parsed);

    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  deps?: GraphRagHandlerDeps,
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const url = new URL(request.url);
    const teamId =
      typeof body.teamId === "string"
        ? body.teamId
        : (url.searchParams.get("teamId") ?? "");

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const parsed = createGraphSyncEntitySchema.parse({
      ...body,
      teamId,
    });

    const service = deps?.service ?? getDefaultGraphRagService();
    const result = await service.createEntity(auth, parsed);

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        ...result,
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps?: GraphRagHandlerDeps,
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const url = new URL(request.url);
    const teamId =
      typeof body.teamId === "string"
        ? body.teamId
        : (url.searchParams.get("teamId") ?? "");

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const parsed = updateGraphSyncEntitySchema.parse({
      ...body,
      teamId,
    });

    const service = deps?.service ?? getDefaultGraphRagService();
    const result = await service.updateEntity(auth, parsed);

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        ...result,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps?: GraphRagHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let body: Record<string, unknown> = {};
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      body = await parseJsonBody(request);
    }

    const teamId =
      typeof body.teamId === "string"
        ? body.teamId
        : (url.searchParams.get("teamId") ?? "");
    const id =
      typeof body.id === "string"
        ? body.id
        : (url.searchParams.get("id") ?? "");

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const parsed = deleteGraphSyncEntitySchema.parse({ teamId, id });
    const service = deps?.service ?? getDefaultGraphRagService();
    const result = await service.deleteEntity(auth, parsed.teamId, parsed.id);

    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
