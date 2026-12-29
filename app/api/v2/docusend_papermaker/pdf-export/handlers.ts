import { ZodError } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createExportJobSchema,
  deleteExportJobQuerySchema,
  getDefaultPdfExportService,
  listExportJobsQuerySchema,
  PDF_EXPORT_FEATURE_ID,
  PdfExportService,
  PdfExportServiceError,
  updateExportJobSchema,
} from "@/lib/pdf-export";

export interface PdfExportHandlerDependencies {
  service?: PdfExportService;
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
      ...(extraHeaders ?? {}),
    },
  });
}

function errorResponse(err: unknown): Response {
  if (err instanceof AuthGuardError) {
    return jsonResponse(
      {
        featureId: PDF_EXPORT_FEATURE_ID,
        error: {
          code: err.code,
          message: err.message,
        },
      },
      err.httpStatus,
    );
  }

  if (err instanceof PdfExportServiceError) {
    const extraHeaders: Record<string, string> = {};
    if (err.retryAfterSec !== undefined) {
      extraHeaders["retry-after"] = String(err.retryAfterSec);
    }
    return jsonResponse(
      {
        featureId: PDF_EXPORT_FEATURE_ID,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
      err.httpStatus,
      extraHeaders,
    );
  }

  if (err instanceof ZodError) {
    return jsonResponse(
      {
        featureId: PDF_EXPORT_FEATURE_ID,
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: err.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
      },
      400,
    );
  }

  if (err instanceof EnvConfigError) {
    return jsonResponse(
      {
        featureId: PDF_EXPORT_FEATURE_ID,
        error: {
          code: err.code,
          message: err.message,
        },
      },
      err.httpStatus,
    );
  }

  return jsonResponse(
    {
      featureId: PDF_EXPORT_FEATURE_ID,
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred.",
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
    throw new PdfExportServiceError(
      400,
      "VALIDATION_ERROR",
      "Request body must be valid JSON.",
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PdfExportServiceError(
      400,
      "VALIDATION_ERROR",
      "Request body must be a JSON object.",
    );
  }
  return raw as Record<string, unknown>;
}

export function createPdfExportHandlers(
  deps: PdfExportHandlerDependencies = {},
) {
  const resolveService = (): PdfExportService =>
    deps.service ?? getDefaultPdfExportService();

  async function GET(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const teamId = url.searchParams.get("teamId")?.trim() ?? "";
      const actor = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
        deps: deps.authDeps,
      });

      const query = listExportJobsQuerySchema.parse({
        teamId,
        documentId: url.searchParams.get("documentId") ?? undefined,
        status: url.searchParams.get("status") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
      });

      const result = await resolveService().listExportJobs(actor, query);
      return jsonResponse(
        {
          featureId: PDF_EXPORT_FEATURE_ID,
          ...result,
        },
        200,
      );
    } catch (err) {
      return errorResponse(err);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const body = await parseJsonBody(request);
      const teamId = typeof body.teamId === "string" ? body.teamId.trim() : "";

      const actor = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
        deps: deps.authDeps,
      });

      const parsed = createExportJobSchema.parse(body);
      const result = await resolveService().createExportJob(actor, parsed);

      return jsonResponse(
        {
          featureId: PDF_EXPORT_FEATURE_ID,
          ...result,
        },
        result.deduplicated ? 200 : 201,
      );
    } catch (err) {
      return errorResponse(err);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    try {
      const body = await parseJsonBody(request);
      const teamId = typeof body.teamId === "string" ? body.teamId.trim() : "";

      const actor = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: deps.authDeps,
      });

      const parsed = updateExportJobSchema.parse(body);
      const result = await resolveService().updateExportJob(actor, parsed);

      return jsonResponse(
        {
          featureId: PDF_EXPORT_FEATURE_ID,
          ...result,
        },
        200,
      );
    } catch (err) {
      return errorResponse(err);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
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

      const actor = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: deps.authDeps,
      });

      const parsed = deleteExportJobQuerySchema.parse({ teamId, id });
      const result = await resolveService().deleteExportJob(actor, parsed);

      return jsonResponse(
        {
          featureId: PDF_EXPORT_FEATURE_ID,
          ...result,
        },
        200,
      );
    } catch (err) {
      return errorResponse(err);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createPdfExportHandlers();

export const handleGet = defaultHandlers.GET;
export const handlePost = defaultHandlers.POST;
export const handlePatch = defaultHandlers.PATCH;
export const handleDelete = defaultHandlers.DELETE;
