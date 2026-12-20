import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createMaReadinessScoreSchema,
  deleteMaReadinessScoreSchema,
  listMaReadinessScoresSchema,
  updateMaReadinessScoreSchema,
} from "@/lib/ma-readiness-scorer/schema";
import {
  MaReadinessScorerError,
  MaReadinessScorerService,
} from "@/lib/ma-readiness-scorer/service";

export interface RouteHandlerDeps {
  service?: MaReadinessScorerService;
  authDeps?: Partial<AuthDependencies>;
}

const DEFAULT_SERVICE = new MaReadinessScorerService();

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(extraHeaders ?? {}),
  };
  return new Response(JSON.stringify(body), { status, headers });
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (error instanceof MaReadinessScorerError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "Retry-After": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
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
        message: "An unexpected error occurred.",
      },
    },
    500,
  );
}

async function parseJsonBody(
  request: Request,
): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
  try {
    const data: unknown = await request.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: jsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        400,
      ),
    };
  }
}

export async function handleGet(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const id = url.searchParams.get("id")?.trim() || undefined;
    const rawParams = {
      teamId: url.searchParams.get("teamId") ?? "",
      sectorTaxonomy: url.searchParams.get("sectorTaxonomy") || undefined,
      status: url.searchParams.get("status") || undefined,
      limit: url.searchParams.get("limit") || undefined,
    };

    const parsed = listMaReadinessScoresSchema.safeParse(rawParams);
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

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? DEFAULT_SERVICE;
    if (id) {
      const item = await service.getScore(id, auth.teamId);
      return jsonResponse({ data: item }, 200);
    }

    const items = await service.listScores({
      teamId: auth.teamId,
      sectorTaxonomy: parsed.data.sectorTaxonomy,
      status: parsed.data.status,
      limit: parsed.data.limit,
    });
    return jsonResponse({ data: items }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<Response> {
  try {
    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) {
      return bodyResult.response;
    }

    const parsed = createMaReadinessScoreSchema.safeParse(bodyResult.data);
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.createScore(parsed.data, auth.userId);
    const statusCode = result.deduplicated ? 200 : 201;
    return jsonResponse(
      {
        data: result.record,
        deduplicated: Boolean(result.deduplicated),
        event: result.event,
      },
      statusCode,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<Response> {
  try {
    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) {
      return bodyResult.response;
    }

    const parsed = updateMaReadinessScoreSchema.safeParse(bodyResult.data);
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
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.updateScore(parsed.data, auth.userId);
    return jsonResponse(
      {
        data: result.record,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps: RouteHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const idParam = url.searchParams.get("id");
    const teamIdParam = url.searchParams.get("teamId");

    let candidate: unknown;
    if (idParam && teamIdParam) {
      candidate = { id: idParam, teamId: teamIdParam };
    } else {
      const bodyResult = await parseJsonBody(request);
      if (!bodyResult.ok) {
        return bodyResult.response;
      }
      candidate = bodyResult.data;
    }

    const parsed = deleteMaReadinessScoreSchema.safeParse(candidate);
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.deleteScore(
      parsed.data.id,
      auth.teamId,
      auth.userId,
    );
    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
