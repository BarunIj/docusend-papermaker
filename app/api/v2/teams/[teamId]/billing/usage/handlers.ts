import { AuthGuardError, requireTeamAuth } from "@/lib/api/v2/docusend-auth";
import { UsageMeteringService } from "@/lib/usage-metering/service";
import { UsageMeteringError } from "@/lib/usage-metering/types";

export interface BillingUsageHandlerDeps {
  requireAuth?: typeof requireTeamAuth;
  authDeps?: Parameters<typeof requireTeamAuth>[0]["deps"];
  service?: UsageMeteringService;
}

interface HttpCodedErrorLike {
  httpStatus: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

function isHttpCodedError(error: unknown): error is HttpCodedErrorLike {
  if (error === null || typeof error !== "object") {
    return false;
  }
  const candidate = error as Record<string, unknown>;
  return (
    typeof candidate.httpStatus === "number" &&
    typeof candidate.code === "string" &&
    typeof candidate.message === "string"
  );
}

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export async function handleGetBillingUsage(
  request: Request,
  teamId: string,
  deps?: BillingUsageHandlerDeps,
): Promise<Response> {
  try {
    const authFn = deps?.requireAuth ?? requireTeamAuth;
    await authFn({
      request,
      teamId,
      allowedRoles: ["MANAGER", "ADMIN", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? new UsageMeteringService();
    const summary = await service.getUsageSummary(teamId);
    return jsonResponse(summary, 200);
  } catch (error: unknown) {
    if (error instanceof AuthGuardError) {
      return jsonResponse(
        {
          error: {
            code: error.code,
            message: error.message,
          },
        },
        error.httpStatus,
      );
    }

    if (error instanceof UsageMeteringError) {
      return jsonResponse(
        {
          error: {
            code: error.code,
            message: error.message,
            details: error.details,
          },
        },
        error.httpStatus,
      );
    }

    if (isHttpCodedError(error)) {
      return jsonResponse(
        {
          error: {
            code: error.code,
            message: error.message,
            details: error.details,
          },
        },
        error.httpStatus,
      );
    }

    return jsonResponse(
      {
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to load team billing usage.",
        },
      },
      500,
    );
  }
}
