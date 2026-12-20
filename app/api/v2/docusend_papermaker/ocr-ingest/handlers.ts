import { ZodError } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  getDefaultOcrIngestService,
  OCR_INGEST_FEATURE_ID,
  OcrIngestService,
  OcrIngestServiceError,
  type OcrEngineTier,
  type OcrJobStatus,
} from "@/lib/ocr-ingest";

export interface OcrIngestRouteDeps {
  service?: OcrIngestService;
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
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(extraHeaders ?? {}),
    },
  });
}

function handleRouteError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        featureId: OCR_INGEST_FEATURE_ID,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.httpStatus,
    );
  }

  if (error instanceof OcrIngestServiceError) {
    return jsonResponse(
      {
        featureId: OCR_INGEST_FEATURE_ID,
        error: {
          code: error.code,
          message: error.message,
          ...(error.retryAfterSec !== undefined
            ? { retryAfterSec: error.retryAfterSec }
            : {}),
        },
      },
      error.httpStatus,
      error.retryAfterSec !== undefined
        ? { "Retry-After": String(error.retryAfterSec) }
        : undefined,
    );
  }

  if (error instanceof ZodError) {
    return jsonResponse(
      {
        featureId: OCR_INGEST_FEATURE_ID,
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: error.issues,
        },
      },
      400,
    );
  }

  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        featureId: OCR_INGEST_FEATURE_ID,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.httpStatus,
    );
  }

  return jsonResponse(
    {
      featureId: OCR_INGEST_FEATURE_ID,
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred while processing OCR ingestion.",
      },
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
      throw new OcrIngestServiceError(
        400,
        "INVALID_JSON_BODY",
        "Request body must be a JSON object.",
      );
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof OcrIngestServiceError) {
      throw error;
    }
    throw new OcrIngestServiceError(
      400,
      "INVALID_JSON_BODY",
      "Malformed JSON request body.",
    );
  }
}

export async function handleGet(
  request: Request,
  deps: OcrIngestRouteDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId")?.trim() ?? "";
    if (!teamId) {
      throw new OcrIngestServiceError(
        400,
        "MISSING_TEAM_ID",
        "Query parameter teamId is required.",
      );
    }

    await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultOcrIngestService();
    const id = url.searchParams.get("id")?.trim();

    if (id) {
      const job = await service.getJobById(teamId, id);
      return jsonResponse(
        {
          featureId: OCR_INGEST_FEATURE_ID,
          job,
        },
        200,
      );
    }

    const documentId = url.searchParams.get("documentId")?.trim() || undefined;
    const status =
      (url.searchParams.get("status")?.trim() as OcrJobStatus | undefined) ||
      undefined;
    const engineTier =
      (url.searchParams.get("engineTier")?.trim() as
        OcrEngineTier | undefined) || undefined;
    const limitParam = url.searchParams.get("limit");
    const offsetParam = url.searchParams.get("offset");

    const jobs = await service.listJobs({
      teamId,
      documentId,
      status,
      engineTier,
      limit: limitParam !== null ? Number(limitParam) : undefined,
      offset: offsetParam !== null ? Number(offsetParam) : undefined,
    });

    return jsonResponse(
      {
        featureId: OCR_INGEST_FEATURE_ID,
        jobs,
        count: jobs.length,
        degraded:
          service.isCircuitOpen(teamId) ||
          jobs.some((job) => job.status === "DEGRADED"),
      },
      200,
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: OcrIngestRouteDeps = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const teamId = typeof body.teamId === "string" ? body.teamId.trim() : "";
    if (!teamId) {
      throw new OcrIngestServiceError(
        400,
        "MISSING_TEAM_ID",
        "Field teamId is required.",
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultOcrIngestService();
    const result = await service.createJob(
      body as Parameters<OcrIngestService["createJob"]>[0],
      auth.userId,
    );

    return jsonResponse(
      {
        featureId: OCR_INGEST_FEATURE_ID,
        job: result.job,
        idempotentReplay: result.idempotentReplay,
        degraded: result.degraded,
        event: result.event,
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps: OcrIngestRouteDeps = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const teamId = typeof body.teamId === "string" ? body.teamId.trim() : "";
    if (!teamId) {
      throw new OcrIngestServiceError(
        400,
        "MISSING_TEAM_ID",
        "Field teamId is required.",
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultOcrIngestService();
    const result = await service.updateJob(
      body as Parameters<OcrIngestService["updateJob"]>[0],
      auth.userId,
    );

    return jsonResponse(
      {
        featureId: OCR_INGEST_FEATURE_ID,
        job: result.job,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps: OcrIngestRouteDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let teamId = url.searchParams.get("teamId")?.trim() ?? "";
    let id = url.searchParams.get("id")?.trim() ?? "";

    if (!teamId || !id) {
      const contentType = request.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const body = await parseJsonBody(request);
        if (!teamId && typeof body.teamId === "string") {
          teamId = body.teamId.trim();
        }
        if (!id && typeof body.id === "string") {
          id = body.id.trim();
        }
      }
    }

    if (!teamId) {
      throw new OcrIngestServiceError(
        400,
        "MISSING_TEAM_ID",
        "Parameter teamId is required.",
      );
    }

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultOcrIngestService();
    const result = await service.deleteJob({ teamId, id }, auth.userId);

    return jsonResponse(
      {
        featureId: OCR_INGEST_FEATURE_ID,
        deleted: result.deleted,
        id: result.id,
        teamId: result.teamId,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
