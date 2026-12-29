import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  WebWorkspaceService,
  WebWorkspaceServiceError,
  createWebWorkspaceSchema,
  deleteWebWorkspaceSchema,
  listWebWorkspaceQuerySchema,
  updateWebWorkspaceSchema,
} from "@/lib/web-workspace";

export interface WebWorkspaceHandlerDeps {
  service?: WebWorkspaceService;
  authDeps?: Partial<AuthDependencies>;
}

const DEFAULT_HEADERS = {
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
      ...DEFAULT_HEADERS,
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
  if (error instanceof WebWorkspaceServiceError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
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
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred.",
      },
    },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown | null> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export function createWebWorkspaceHandlers(deps: WebWorkspaceHandlerDeps = {}) {
  const getService = () => deps.service ?? new WebWorkspaceService();

  return {
    async GET(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const parsed = listWebWorkspaceQuerySchema.safeParse({
          teamId: url.searchParams.get("teamId") ?? "",
          userId: url.searchParams.get("userId") ?? undefined,
          status: url.searchParams.get("status") ?? undefined,
        });
        if (!parsed.success) {
          return jsonResponse(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "Invalid query parameters.",
                issues: parsed.error.issues,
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

        const result = await getService().listSessions(auth.teamId, {
          userId: parsed.data.userId,
          status: parsed.data.status,
        });

        return jsonResponse(result, 200);
      } catch (error) {
        return handleError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        const rawBody = await parseJsonBody(request);
        if (rawBody === null) {
          return jsonResponse(
            {
              error: {
                code: "INVALID_JSON",
                message: "Request body must be valid JSON.",
              },
            },
            400,
          );
        }

        const parsed = createWebWorkspaceSchema.safeParse(rawBody);
        if (!parsed.success) {
          return jsonResponse(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "Invalid create workspace session payload.",
                issues: parsed.error.issues,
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

        const result = await getService().createSession({
          teamId: auth.teamId,
          idempotencyKey: parsed.data.idempotencyKey,
          userId: parsed.data.userId ?? auth.userId,
          prefsJson: parsed.data.prefsJson,
          onboardingDone: parsed.data.onboardingDone,
          lcpMs: parsed.data.lcpMs,
          status: parsed.data.status,
          payloadJson: parsed.data.payloadJson,
          createdByUserId: auth.userId,
        });

        return jsonResponse(result, result.idempotentReplay ? 200 : 201);
      } catch (error) {
        return handleError(error);
      }
    },

    async PATCH(request: Request): Promise<Response> {
      try {
        const rawBody = await parseJsonBody(request);
        if (rawBody === null) {
          return jsonResponse(
            {
              error: {
                code: "INVALID_JSON",
                message: "Request body must be valid JSON.",
              },
            },
            400,
          );
        }

        const parsed = updateWebWorkspaceSchema.safeParse(rawBody);
        if (!parsed.success) {
          return jsonResponse(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "Invalid update workspace session payload.",
                issues: parsed.error.issues,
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

        const result = await getService().updateSession({
          teamId: auth.teamId,
          id: parsed.data.id,
          expectedVersion: parsed.data.expectedVersion,
          prefsJson: parsed.data.prefsJson,
          onboardingDone: parsed.data.onboardingDone,
          lcpMs: parsed.data.lcpMs,
          status: parsed.data.status,
          payloadJson: parsed.data.payloadJson,
          updatedByUserId: auth.userId,
        });

        return jsonResponse(result, 200);
      } catch (error) {
        return handleError(error);
      }
    },

    async DELETE(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const rawBody = await parseJsonBody(request);
        const source =
          rawBody && typeof rawBody === "object"
            ? (rawBody as Record<string, unknown>)
            : {};

        const parsed = deleteWebWorkspaceSchema.safeParse({
          teamId:
            (typeof source.teamId === "string" ? source.teamId : undefined) ??
            url.searchParams.get("teamId") ??
            "",
          id:
            (typeof source.id === "string" ? source.id : undefined) ??
            url.searchParams.get("id") ??
            "",
        });
        if (!parsed.success) {
          return jsonResponse(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "Invalid delete workspace session payload.",
                issues: parsed.error.issues,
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

        const result = await getService().deleteSession({
          teamId: auth.teamId,
          id: parsed.data.id,
        });

        return jsonResponse(result, 200);
      } catch (error) {
        return handleError(error);
      }
    },
  };
}
