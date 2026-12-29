import type { AgencyPortalRepository } from "@/lib/agency-portal/prisma-repository";
import { AgencyPortalService } from "@/lib/agency-portal/service";
import {
  AgencyPortalError,
  type CreateClientWorkspaceInput,
} from "@/lib/agency-portal/types";
import { AuthGuardError, requireTeamAuth } from "@/lib/api/v2/docusend-auth";

export interface AgencyWorkspacesHandlerDeps {
  service?: AgencyPortalService;
  repository?: AgencyPortalRepository;
  authDeps?: Record<string, unknown>;
  requireTeamAuthFn?: typeof requireTeamAuth;
}

interface HttpErrorLike {
  httpStatus: number;
  code: string;
  message: string;
}

function isHttpErrorLike(error: unknown): error is HttpErrorLike {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const candidate = error as Record<string, unknown>;
  return (
    typeof candidate.httpStatus === "number" &&
    typeof candidate.code === "string" &&
    typeof candidate.message === "string"
  );
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function handleError(error: unknown): Response {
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

  if (error instanceof AgencyPortalError) {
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

  if (isHttpErrorLike(error)) {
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

  return jsonResponse(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message:
          "An unexpected error occurred while processing agency workspaces.",
      },
    },
    500,
  );
}

function resolveService(
  deps: AgencyWorkspacesHandlerDeps,
): AgencyPortalService {
  if (deps.service) {
    return deps.service;
  }
  return new AgencyPortalService({ repository: deps.repository });
}

export async function handleGetAgencyWorkspaces(
  request: Request,
  teamId: string,
  deps: AgencyWorkspacesHandlerDeps = {},
): Promise<Response> {
  try {
    const authGuard = deps.requireTeamAuthFn ?? requireTeamAuth;
    await authGuard({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps as never,
    });

    const service = resolveService(deps);
    const workspaces = await service.listClientWorkspaces(teamId);

    return jsonResponse({ workspaces }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostAgencyWorkspace(
  request: Request,
  teamId: string,
  deps: AgencyWorkspacesHandlerDeps = {},
): Promise<Response> {
  try {
    const authGuard = deps.requireTeamAuthFn ?? requireTeamAuth;
    await authGuard({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps as never,
    });

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      throw new AgencyPortalError(
        400,
        "INVALID_INPUT",
        "Request body must be valid JSON.",
      );
    }

    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload)
    ) {
      throw new AgencyPortalError(
        400,
        "INVALID_INPUT",
        "Request body must be a JSON object.",
      );
    }

    const body = payload as Record<string, unknown>;
    const input: CreateClientWorkspaceInput = {
      clientName: typeof body.clientName === "string" ? body.clientName : "",
      slug: typeof body.slug === "string" ? body.slug : "",
      brandColor:
        body.brandColor === undefined
          ? undefined
          : body.brandColor === null
            ? null
            : String(body.brandColor),
      customLogoUrl:
        body.customLogoUrl === undefined
          ? undefined
          : body.customLogoUrl === null
            ? null
            : String(body.customLogoUrl),
      active: body.active === undefined ? undefined : Boolean(body.active),
    };

    const service = resolveService(deps);
    const workspace = await service.createClientWorkspace(teamId, input);

    return jsonResponse({ workspace }, 201);
  } catch (error) {
    return handleError(error);
  }
}
