import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  WebauthnStepupPolicyService,
  WebauthnStepupServiceError,
  createWebauthnStepupPolicySchema,
  deleteWebauthnStepupPolicySchema,
  listWebauthnStepupPolicyQuerySchema,
  updateWebauthnStepupPolicySchema,
} from "@/lib/webauthn-stepup-policy";

export interface RouteHandlerDependencies {
  service?: WebauthnStepupPolicyService;
  authDeps?: Partial<AuthDependencies>;
}

const defaultService = new WebauthnStepupPolicyService();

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

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (error instanceof WebauthnStepupServiceError) {
    const extra: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      extra["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
      extra,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  const message =
    error instanceof Error ? error.message : "Internal server error.";
  return jsonResponse({ error: { code: "INTERNAL_ERROR", message } }, 500);
}

async function parseJsonBody(
  request: Request,
): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
  try {
    const data = await request.json();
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

export async function handleGetWebauthnStepupPolicy(
  request: Request,
  deps: RouteHandlerDependencies = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listWebauthnStepupPolicyQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      folderId: url.searchParams.get("folderId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
    });
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid query parameters.",
            details: parsed.error.flatten().fieldErrors,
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

    const service = deps.service ?? defaultService;
    const result = await service.listPolicies(auth.teamId, {
      folderId: parsed.data.folderId,
      status: parsed.data.status,
    });
    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostWebauthnStepupPolicy(
  request: Request,
  deps: RouteHandlerDependencies = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    if (!body.ok) return body.response;

    const parsed = createWebauthnStepupPolicySchema.safeParse(body.data);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid request payload.",
            details: parsed.error.flatten().fieldErrors,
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

    const service = deps.service ?? defaultService;
    const result = await service.createPolicy(parsed.data, auth.userId);
    return jsonResponse(
      {
        data: result.data,
        event: result.event,
        idempotentReplay: Boolean(result.idempotentReplay),
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatchWebauthnStepupPolicy(
  request: Request,
  deps: RouteHandlerDependencies = {},
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    if (!body.ok) return body.response;

    const parsed = updateWebauthnStepupPolicySchema.safeParse(body.data);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid update payload.",
            details: parsed.error.flatten().fieldErrors,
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

    const service = deps.service ?? defaultService;
    const result = await service.updatePolicy(parsed.data, auth.userId);
    return jsonResponse({ data: result.data, event: result.event }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteWebauthnStepupPolicy(
  request: Request,
  deps: RouteHandlerDependencies = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const idFromQuery = url.searchParams.get("id");
    const teamIdFromQuery = url.searchParams.get("teamId");

    let rawInput: unknown;
    if (idFromQuery && teamIdFromQuery) {
      rawInput = { id: idFromQuery, teamId: teamIdFromQuery };
    } else {
      const body = await parseJsonBody(request);
      if (!body.ok) return body.response;
      rawInput = body.data;
    }

    const parsed = deleteWebauthnStepupPolicySchema.safeParse(rawInput);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid delete payload.",
            details: parsed.error.flatten().fieldErrors,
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

    const service = deps.service ?? defaultService;
    const result = await service.deletePolicy(parsed.data, auth.userId);
    return jsonResponse({ data: result.data, event: result.event }, 200);
  } catch (error) {
    return handleError(error);
  }
}
