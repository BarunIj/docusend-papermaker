import { ZodError } from "zod";

import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  CreateMetricDriftScanSchema,
  DeleteMetricDriftScanSchema,
  FEATURE_ID,
  ListMetricDriftScansQuerySchema,
  MetricDriftScannerService,
  MetricDriftServiceError,
  UpdateMetricDriftScanSchema,
} from "@/lib/metric-drift-scanner";

const BASE_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...BASE_HEADERS,
      ...(extraHeaders ?? {}),
    },
  });
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (error instanceof MetricDriftServiceError) {
    const extra: Record<string, string> = {};
    if (error.httpStatus === 429 && error.retryAfterSec !== undefined) {
      extra["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
      extra,
    );
  }
  if (error instanceof ZodError) {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid request payload.",
          issues: error.issues,
        },
      },
      400,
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

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new MetricDriftServiceError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export interface MetricDriftHandlerDependencies {
  service?: MetricDriftScannerService;
  authDeps?: Partial<AuthDependencies>;
}

export function createMetricDriftHandlers(
  deps: MetricDriftHandlerDependencies = {},
) {
  const service = deps.service ?? new MetricDriftScannerService();

  return {
    async GET(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const query = ListMetricDriftScansQuerySchema.parse({
          teamId: url.searchParams.get("teamId") ?? "",
          metricName: url.searchParams.get("metricName") ?? undefined,
          status: url.searchParams.get("status") ?? undefined,
          limit: url.searchParams.get("limit") ?? undefined,
        });

        await requireTeamAuth({
          request,
          teamId: query.teamId,
          allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
          deps: deps.authDeps,
        });

        const result = await service.listScans(query);
        return jsonResponse({ featureId: FEATURE_ID, ...result }, 200);
      } catch (error) {
        return handleError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        const rawBody = await parseJsonBody(request);
        const input = CreateMetricDriftScanSchema.parse(rawBody);

        const auth = await requireTeamAuth({
          request,
          teamId: input.teamId,
          allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
          deps: deps.authDeps,
        });

        const result = await service.createScan(input, auth.userId);
        const statusCode = result.idempotentReplay ? 200 : 201;
        return jsonResponse({ featureId: FEATURE_ID, ...result }, statusCode);
      } catch (error) {
        return handleError(error);
      }
    },

    async PATCH(request: Request): Promise<Response> {
      try {
        const rawBody = await parseJsonBody(request);
        const input = UpdateMetricDriftScanSchema.parse(rawBody);

        const auth = await requireTeamAuth({
          request,
          teamId: input.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const result = await service.updateScanStatus(input, auth.userId);
        return jsonResponse({ featureId: FEATURE_ID, ...result }, 200);
      } catch (error) {
        return handleError(error);
      }
    },

    async DELETE(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        let teamId = url.searchParams.get("teamId") ?? undefined;
        let id = url.searchParams.get("id") ?? undefined;

        if (!teamId || !id) {
          const text = await request.text();
          if (text.trim().length > 0) {
            let parsed: Record<string, unknown>;
            try {
              parsed = JSON.parse(text) as Record<string, unknown>;
            } catch {
              throw new MetricDriftServiceError(
                400,
                "INVALID_JSON",
                "Request body must be valid JSON.",
              );
            }
            teamId =
              teamId ??
              (typeof parsed.teamId === "string" ? parsed.teamId : undefined);
            id = id ?? (typeof parsed.id === "string" ? parsed.id : undefined);
          }
        }

        const input = DeleteMetricDriftScanSchema.parse({
          teamId: teamId ?? "",
          id: id ?? "",
        });

        const auth = await requireTeamAuth({
          request,
          teamId: input.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const result = await service.deleteScan(input, auth.userId);
        return jsonResponse({ featureId: FEATURE_ID, ...result }, 200);
      } catch (error) {
        return handleError(error);
      }
    },
  };
}

const defaultHandlers = createMetricDriftHandlers();

export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
export const PATCH = defaultHandlers.PATCH;
export const DELETE = defaultHandlers.DELETE;
