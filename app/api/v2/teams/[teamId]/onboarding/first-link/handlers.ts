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

function extractActorUserId(authResult: unknown): string {
  if (authResult && typeof authResult === "object") {
    const record = authResult as Record<string, unknown>;
    if (typeof record.userId === "string" && record.userId.trim().length > 0) {
      return record.userId.trim();
    }
    if (
      typeof record.actorId === "string" &&
      record.actorId.trim().length > 0
    ) {
      return record.actorId.trim();
    }
    const user = record.user as Record<string, unknown> | undefined;
    if (user && typeof user.id === "string" && user.id.trim().length > 0) {
      return user.id.trim();
    }
  }
  return "authenticated-member";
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
      allowedRoles: ["OWNER", "ADMIN", "MEMBER"],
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
    const userId = extractActorUserId(authResult);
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
