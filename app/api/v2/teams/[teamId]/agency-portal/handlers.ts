import type { AgencyPortalRepository } from "@/lib/agency-portal/prisma-repository";
import { AgencyPortalService } from "@/lib/agency-portal/service";
import {
  AgencyPortalError,
  type UpsertAgencyPortalConfigInput,
} from "@/lib/agency-portal/types";
import { AuthGuardError, requireTeamAuth } from "@/lib/api/v2/docusend-auth";

export interface AgencyPortalHandlerDeps {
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
          "An unexpected error occurred while processing the agency portal request.",
      },
    },
    500,
  );
}

function resolveService(deps: AgencyPortalHandlerDeps): AgencyPortalService {
  if (deps.service) {
    return deps.service;
  }
  return new AgencyPortalService({ repository: deps.repository });
}

export async function handleGetAgencyPortal(
  request: Request,
  teamId: string,
  deps: AgencyPortalHandlerDeps = {},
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
    const config = await service.getPortalConfig(teamId);

    return jsonResponse({ config }, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePutAgencyPortal(
  request: Request,
  teamId: string,
  deps: AgencyPortalHandlerDeps = {},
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
    const service = resolveService(deps);

    if (body.action === "verify-domain") {
      if (!Array.isArray(body.dnsRecords)) {
        throw new AgencyPortalError(
          400,
          "INVALID_INPUT",
          "dnsRecords must be an array of strings.",
        );
      }
      const dnsRecords = body.dnsRecords.filter(
        (entry): entry is string => typeof entry === "string",
      );
      const result = await service.verifyCustomDomain(teamId, dnsRecords);
      return jsonResponse(result, result.verified ? 200 : 422);
    }

    const input: UpsertAgencyPortalConfigInput = {
      agencyName: typeof body.agencyName === "string" ? body.agencyName : "",
      customDomain:
        body.customDomain === undefined
          ? undefined
          : body.customDomain === null
            ? null
            : String(body.customDomain),
      hidePoweredBy:
        body.hidePoweredBy === undefined
          ? undefined
          : Boolean(body.hidePoweredBy),
      logoUrl:
        body.logoUrl === undefined
          ? undefined
          : body.logoUrl === null
            ? null
            : String(body.logoUrl),
      primaryColor:
        body.primaryColor === undefined ? undefined : String(body.primaryColor),
      customSenderDomain:
        body.customSenderDomain === undefined
          ? undefined
          : body.customSenderDomain === null
            ? null
            : String(body.customSenderDomain),
      expectedVersion:
        typeof body.expectedVersion === "number"
          ? body.expectedVersion
          : undefined,
    };

    const config = await service.upsertPortalConfig(teamId, input);
    return jsonResponse({ config }, 200);
  } catch (error) {
    return handleError(error);
  }
}
