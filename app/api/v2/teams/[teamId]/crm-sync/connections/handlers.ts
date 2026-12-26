import {
  AuthGuardError,
  type TeamMemberRole,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { CrmSyncService } from "@/lib/crm-sync/service";
import {
  type ConnectProviderInput,
  CrmSyncError,
  isCrmProvider,
} from "@/lib/crm-sync/types";

export interface CrmConnectionsHandlerDeps {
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
        message:
          "An unexpected error occurred while processing CRM connections.",
      },
    },
    500,
  );
}

async function authorizeTeam(
  request: Request,
  teamId: string,
  allowedRoles: TeamMemberRole[],
  deps?: CrmConnectionsHandlerDeps,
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

export async function handleGetCrmConnections(
  request: Request,
  teamId: string,
  deps?: CrmConnectionsHandlerDeps,
): Promise<Response> {
  try {
    await authorizeTeam(request, teamId, ["ADMIN", "MANAGER", "MEMBER"], deps);
    const service = deps?.service ?? new CrmSyncService();
    const connections = await service.listConnections(teamId);
    return jsonResponse({ connections }, 200);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function handlePostCrmConnection(
  request: Request,
  teamId: string,
  deps?: CrmConnectionsHandlerDeps,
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

    const payload = body as Partial<ConnectProviderInput>;
    const service = deps?.service ?? new CrmSyncService();
    const connection = await service.connectProvider(teamId, {
      provider: payload.provider as ConnectProviderInput["provider"],
      accessToken: payload.accessToken as string,
      refreshToken: payload.refreshToken ?? null,
      scopes: Array.isArray(payload.scopes) ? payload.scopes : [],
      fieldMapping: payload.fieldMapping,
    });

    return jsonResponse({ connection }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function handleDeleteCrmConnection(
  request: Request,
  teamId: string,
  deps?: CrmConnectionsHandlerDeps,
): Promise<Response> {
  try {
    await authorizeTeam(request, teamId, ["ADMIN", "MANAGER"], deps);

    const url = new URL(request.url);
    let providerParam: unknown = url.searchParams.get("provider");

    if (!providerParam) {
      try {
        const body: unknown = await request.json();
        if (typeof body === "object" && body !== null && "provider" in body) {
          providerParam = (body as { provider: unknown }).provider;
        }
      } catch {
        // Ignore empty body when query param is missing
      }
    }

    if (!isCrmProvider(providerParam)) {
      throw new CrmSyncError(
        400,
        "INVALID_PROVIDER",
        'Query or body parameter "provider" must be "HUBSPOT" or "PIPEDRIVE".',
      );
    }

    const service = deps?.service ?? new CrmSyncService();
    const connection = await service.revokeConnection(teamId, providerParam);
    return jsonResponse({ connection }, 200);
  } catch (error) {
    return handleRouteError(error);
  }
}
