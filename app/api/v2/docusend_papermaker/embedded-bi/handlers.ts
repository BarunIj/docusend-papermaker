import { ZodError } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  EMBEDDED_BI_FEATURE_ID,
  EmbeddedBiServiceError,
  getDefaultEmbeddedBiService,
  type EmbeddedBiService,
  type ReportScheduleStatus,
} from "@/lib/embedded-bi";

export interface EmbeddedBiHandlerDeps {
  authDeps?: Partial<AuthDependencies>;
  service?: EmbeddedBiService;
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(extraHeaders ?? {}),
  };
  return new Response(JSON.stringify(body), { status, headers });
}

function errorResponse(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        featureId: EMBEDDED_BI_FEATURE_ID,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.httpStatus,
    );
  }

  if (error instanceof EmbeddedBiServiceError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      {
        featureId: EMBEDDED_BI_FEATURE_ID,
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

  if (error instanceof ZodError) {
    return jsonResponse(
      {
        featureId: EMBEDDED_BI_FEATURE_ID,
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
      },
      400,
    );
  }

  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        featureId: EMBEDDED_BI_FEATURE_ID,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      500,
    );
  }

  return jsonResponse(
    {
      featureId: EMBEDDED_BI_FEATURE_ID,
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred processing the request.",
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
    throw new EmbeddedBiServiceError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new EmbeddedBiServiceError(
      400,
      "INVALID_JSON",
      "Request body must be a JSON object.",
    );
  }
  return raw as Record<string, unknown>;
}

function getQueryParam(request: Request, key: string): string | undefined {
  const url = new URL(request.url);
  const val = url.searchParams.get(key);
  return val !== null && val.trim() !== "" ? val.trim() : undefined;
}

export async function handleGet(
  request: Request,
  deps: EmbeddedBiHandlerDeps = {},
): Promise<Response> {
  try {
    const teamId = getQueryParam(request, "teamId") ?? "";
    const status = getQueryParam(request, "status") as
      ReportScheduleStatus | undefined;
    const dashboardSlug = getQueryParam(request, "dashboardSlug");
    const limitParam = getQueryParam(request, "limit");

    await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultEmbeddedBiService();
    const result = await service.listSchedules({
      teamId,
      status,
      dashboardSlug,
      limit: limitParam !== undefined ? Number(limitParam) : undefined,
    });

    return jsonResponse(
      {
        featureId: result.featureId,
        data: result.data,
        degraded: result.degraded ?? false,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function handlePost(
  request: Request,
  deps: EmbeddedBiHandlerDeps = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const queryTeamId = getQueryParam(request, "teamId");
    const teamId =
      typeof body.teamId === "string" ? body.teamId : (queryTeamId ?? "");

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultEmbeddedBiService();
    const result = await service.createSchedule(
      {
        teamId: auth.teamId,
        idempotencyKey: String(body.idempotencyKey ?? ""),
        dashboardSlug: String(body.dashboardSlug ?? ""),
        cronExpression:
          body.cronExpression !== undefined
            ? String(body.cronExpression)
            : undefined,
        jwtTtlSeconds:
          body.jwtTtlSeconds !== undefined
            ? Number(body.jwtTtlSeconds)
            : undefined,
        renderP95Ms:
          body.renderP95Ms !== undefined ? Number(body.renderP95Ms) : undefined,
        status:
          body.status !== undefined
            ? (String(body.status) as ReportScheduleStatus)
            : undefined,
        payloadJson:
          body.payloadJson &&
          typeof body.payloadJson === "object" &&
          !Array.isArray(body.payloadJson)
            ? (body.payloadJson as Record<string, unknown>)
            : undefined,
      },
      auth.userId,
    );

    const status = result.idempotentReplay ? 200 : 201;
    const extraHeaders = result.idempotentReplay
      ? { "x-idempotent-replay": "true" }
      : undefined;

    return jsonResponse(
      {
        featureId: result.featureId,
        data: result.data,
        idempotentReplay: result.idempotentReplay ?? false,
        ...(result.embedToken
          ? {
              embedToken: result.embedToken,
              embedTokenExpiresAt: result.embedTokenExpiresAt,
            }
          : {}),
        degraded: result.degraded ?? false,
        event: result.event,
      },
      status,
      extraHeaders,
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function handlePatch(
  request: Request,
  deps: EmbeddedBiHandlerDeps = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const queryTeamId = getQueryParam(request, "teamId");
    const teamId =
      typeof body.teamId === "string" ? body.teamId : (queryTeamId ?? "");

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultEmbeddedBiService();
    const result = await service.updateSchedule(
      {
        teamId: auth.teamId,
        id: String(body.id ?? ""),
        version: Number(body.version),
        dashboardSlug:
          body.dashboardSlug !== undefined
            ? String(body.dashboardSlug)
            : undefined,
        cronExpression:
          body.cronExpression !== undefined
            ? String(body.cronExpression)
            : undefined,
        jwtTtlSeconds:
          body.jwtTtlSeconds !== undefined
            ? Number(body.jwtTtlSeconds)
            : undefined,
        renderP95Ms:
          body.renderP95Ms !== undefined ? Number(body.renderP95Ms) : undefined,
        status:
          body.status !== undefined
            ? (String(body.status) as ReportScheduleStatus)
            : undefined,
        payloadJson:
          body.payloadJson &&
          typeof body.payloadJson === "object" &&
          !Array.isArray(body.payloadJson)
            ? (body.payloadJson as Record<string, unknown>)
            : undefined,
        rotateEmbedToken:
          body.rotateEmbedToken !== undefined
            ? Boolean(body.rotateEmbedToken)
            : undefined,
      },
      auth.userId,
    );

    return jsonResponse(
      {
        featureId: result.featureId,
        data: result.data,
        ...(result.embedToken
          ? {
              embedToken: result.embedToken,
              embedTokenExpiresAt: result.embedTokenExpiresAt,
            }
          : {}),
        degraded: result.degraded ?? false,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function handleDelete(
  request: Request,
  deps: EmbeddedBiHandlerDeps = {},
): Promise<Response> {
  try {
    let body: Record<string, unknown> = {};
    const contentLength = request.headers.get("content-length");
    const contentType = request.headers.get("content-type") ?? "";
    if (
      contentType.includes("application/json") ||
      (contentLength !== null && Number(contentLength) > 0)
    ) {
      body = await parseJsonBody(request);
    }

    const teamId =
      getQueryParam(request, "teamId") ??
      (typeof body.teamId === "string" ? body.teamId : "");
    const id =
      getQueryParam(request, "id") ??
      (typeof body.id === "string" ? body.id : "");
    const versionQuery = getQueryParam(request, "version");
    const version =
      versionQuery !== undefined
        ? Number(versionQuery)
        : body.version !== undefined
          ? Number(body.version)
          : undefined;

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultEmbeddedBiService();
    const result = await service.deleteSchedule(
      {
        teamId: auth.teamId,
        id,
        version,
      },
      auth.userId,
    );

    return jsonResponse(
      {
        featureId: result.featureId,
        data: result.data,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return errorResponse(error);
  }
}
