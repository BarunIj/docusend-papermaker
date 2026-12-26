import {
  AuthGuardError,
  type TeamMemberRole,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { CrmSyncService } from "@/lib/crm-sync/service";
import {
  CrmSyncError,
  type RegisterWebhookEndpointInput,
} from "@/lib/crm-sync/types";

export interface CrmWebhooksHandlerDeps {
  service?: CrmSyncService;
  authDeps?: Parameters<typeof requireTeamAuth>[0]["deps"];
  authenticate?: typeof requireTeamAuth;
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}

function isAuthErrorLike(
  error: unknown,
): error is { httpStatus: number; code: string; message: string } {
  return (
    error instanceof AuthGuardError ||
    (typeof error === "object" &&
      error !== null &&
      "httpStatus" in error &&
      "code" in error &&
      "message" in error &&
      typeof (error as { httpStatus: unknown }).httpStatus === "number" &&
      typeof (error as { code: unknown }).code === "string" &&
      typeof (error as { message: unknown }).message === "string")
  );
}

function handleRouteError(error: unknown): Response {
  if (error instanceof CrmSyncError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (isAuthErrorLike(error)) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred while processing CRM webhooks.",
      },
    },
    500,
  );
}

async function authorizeTeam(
  request: Request,
  teamId: string,
  allowedRoles: TeamMemberRole[],
  deps?: CrmWebhooksHandlerDeps,
): Promise<void> {
  if (deps?.authenticate) {
    await deps.authenticate({
      request,
      teamId,
      allowedRoles,
      deps: deps.authDeps,
    });
    return;
  }
  await requireTeamAuth({
    request,
    teamId,
    allowedRoles,
    deps: deps?.authDeps,
  });
}

export async function handleGetCrmWebhooks(
  request: Request,
  teamId: string,
  deps?: CrmWebhooksHandlerDeps,
): Promise<Response> {
  try {
    await authorizeTeam(request, teamId, ["ADMIN", "MANAGER", "MEMBER"], deps);
    const service = deps?.service ?? new CrmSyncService();
    const webhooks = await service.listWebhookEndpoints(teamId);
    return jsonResponse({ webhooks }, 200);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function handlePostCrmWebhook(
  request: Request,
  teamId: string,
  deps?: CrmWebhooksHandlerDeps,
): Promise<Response> {
  try {
    await authorizeTeam(request, teamId, ["ADMIN", "MANAGER"], deps);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new CrmSyncError(
        400,
        "INVALID_JSON_BODY",
        "Request body must be valid JSON.",
      );
    }

    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new CrmSyncError(
        400,
        "INVALID_REQUEST_BODY",
        "Request body must be a JSON object.",
      );
    }

    const payload = body as Partial<RegisterWebhookEndpointInput>;
    const service = deps?.service ?? new CrmSyncService();
    const webhook = await service.registerWebhookEndpoint(teamId, {
      targetUrl: payload.targetUrl as string,
      signingSecret: payload.signingSecret as string,
      events: Array.isArray(payload.events) ? payload.events : [],
      active: payload.active,
    });

    return jsonResponse({ webhook }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
}
