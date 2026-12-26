import { AuthGuardError, requireTeamAuth } from "@/lib/api/v2/docusend-auth";
import { UsageMeteringService } from "@/lib/usage-metering/service";
import {
  FirstLinkOnboardingInput,
  UsageMeteringError,
} from "@/lib/usage-metering/types";

export interface FirstLinkHandlerDeps {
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

export async function handleCreateFirstLink(
  request: Request,
  teamId: string,
  deps?: FirstLinkHandlerDeps,
): Promise<Response> {
  try {
    const authFn = deps?.requireAuth ?? requireTeamAuth;
    const authResult = await authFn({
      request,
      teamId,
      allowedRoles: ["MANAGER", "ADMIN", "MEMBER"],
      deps: deps?.authDeps,
    });

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse(
        {
          error: {
            code: "INVALID_JSON_BODY",
            message: "Request body must be valid JSON.",
          },
        },
        400,
      );
    }

    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return jsonResponse(
        {
          error: {
            code: "INVALID_REQUEST_BODY",
            message: "Request body must be a JSON object.",
          },
        },
        400,
      );
    }

    const payload = body as Record<string, unknown>;
    const input: FirstLinkOnboardingInput = {
      documentId:
        typeof payload.documentId === "string"
          ? payload.documentId.trim()
          : undefined,
      documentTitle:
        typeof payload.documentTitle === "string" ? payload.documentTitle : "",
      fileName:
        typeof payload.fileName === "string" ? payload.fileName : undefined,
      fileSizeBytes:
        typeof payload.fileSizeBytes === "number" ? payload.fileSizeBytes : -1,
      idempotencyKey:
        typeof payload.idempotencyKey === "string"
          ? payload.idempotencyKey
          : undefined,
    };

    const service = deps?.service ?? new UsageMeteringService();
    const userId = authResult.userId;
    const result = await service.createFirstLinkOnboarding(
      teamId,
      userId,
      input,
    );

    return jsonResponse(result, 201);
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
          message: "Failed to complete first-link onboarding.",
        },
      },
      500,
    );
  }
}
