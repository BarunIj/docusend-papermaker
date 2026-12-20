import { ZodError } from "zod";

import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
  type AuthenticatedTeamContext,
  type TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  FEATURE_ID,
  OnboardingTemplatesError,
  OnboardingTemplatesService,
  PrismaOnboardingTemplatesRepository,
} from "@/lib/onboarding-templates";

export interface OnboardingTemplatesHandlerDeps {
  service?: OnboardingTemplatesService;
  authDeps?: Partial<AuthDependencies>;
  authenticate?: (params: {
    request: Request;
    teamId: string;
    allowedRoles?: TeamMemberRole[];
  }) => Promise<AuthenticatedTeamContext>;
}

const READ_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"];
const WRITE_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"];
const DELETE_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER"];

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Feature-Id": FEATURE_ID,
      ...(extraHeaders ?? {}),
    },
  });
}

function handleRouteError(err: unknown): Response {
  if (err instanceof AuthGuardError) {
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        error: {
          code: err.code,
          message: err.message,
        },
      },
      err.httpStatus,
    );
  }

  if (err instanceof OnboardingTemplatesError) {
    const headers: Record<string, string> = {};
    if (err.httpStatus === 429 && err.retryAfterSec !== undefined) {
      headers["Retry-After"] = String(err.retryAfterSec);
    }
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
      err.httpStatus,
      headers,
    );
  }

  if (err instanceof ZodError) {
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: err.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
      },
      400,
    );
  }

  if (err instanceof EnvConfigError) {
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        error: {
          code: err.code,
          message: "Server signing configuration is incomplete.",
        },
      },
      500,
    );
  }

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
      },
    },
    500,
  );
}

async function parseJsonObject(
  request: Request,
): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new OnboardingTemplatesError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new OnboardingTemplatesError(
      400,
      "INVALID_JSON",
      "Request body must be a JSON object.",
    );
  }

  return parsed as Record<string, unknown>;
}

export function createOnboardingTemplatesHandlers(
  deps?: OnboardingTemplatesHandlerDeps,
) {
  let defaultService: OnboardingTemplatesService | undefined;

  const getService = (): OnboardingTemplatesService => {
    if (deps?.service) return deps.service;
    if (!defaultService) {
      defaultService = new OnboardingTemplatesService(
        new PrismaOnboardingTemplatesRepository(),
      );
    }
    return defaultService;
  };

  const authenticate = async (
    request: Request,
    teamId: string,
    allowedRoles: TeamMemberRole[],
  ): Promise<AuthenticatedTeamContext> => {
    if (deps?.authenticate) {
      return deps.authenticate({ request, teamId, allowedRoles });
    }
    return requireTeamAuth({
      request,
      teamId,
      allowedRoles,
      deps: deps?.authDeps,
    });
  };

  async function GET(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const teamId = url.searchParams.get("teamId") ?? "";
      const actor = await authenticate(request, teamId, READ_ROLES);

      const result = await getService().list(actor, {
        teamId,
        templateSlug: url.searchParams.get("templateSlug") ?? undefined,
        status: (url.searchParams.get("status") ?? undefined) as
          "DRAFT" | "IMPORTING" | "COMPLETED" | "DEGRADED" | undefined,
        sourceSystem: (url.searchParams.get("sourceSystem") ?? undefined) as
          | "csv"
          | "notion"
          | "google_drive"
          | "dropbox"
          | "docusign"
          | "pandadoc"
          | "hubspot"
          | "salesforce"
          | "manual"
          | undefined,
        limit: url.searchParams.has("limit")
          ? Number(url.searchParams.get("limit"))
          : undefined,
        offset: url.searchParams.has("offset")
          ? Number(url.searchParams.get("offset"))
          : undefined,
      });

      return jsonResponse(
        {
          featureId: FEATURE_ID,
          ...result,
        },
        200,
      );
    } catch (err) {
      return handleRouteError(err);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const body = await parseJsonObject(request);
      const teamId =
        typeof body.teamId === "string"
          ? body.teamId
          : (url.searchParams.get("teamId") ?? "");

      const actor = await authenticate(request, teamId, WRITE_ROLES);
      const result = await getService().create(actor, {
        ...(body as Record<string, unknown>),
        teamId,
      } as Parameters<OnboardingTemplatesService["create"]>[1]);

      return jsonResponse(
        {
          featureId: FEATURE_ID,
          ...result,
        },
        result.idempotentReplay ? 200 : 201,
      );
    } catch (err) {
      return handleRouteError(err);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const body = await parseJsonObject(request);
      const teamId =
        typeof body.teamId === "string"
          ? body.teamId
          : (url.searchParams.get("teamId") ?? "");

      const actor = await authenticate(request, teamId, WRITE_ROLES);
      const result = await getService().patch(actor, {
        ...(body as Record<string, unknown>),
        teamId,
      } as Parameters<OnboardingTemplatesService["patch"]>[1]);

      return jsonResponse(
        {
          featureId: FEATURE_ID,
          ...result,
        },
        200,
      );
    } catch (err) {
      return handleRouteError(err);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      let teamId = url.searchParams.get("teamId") ?? "";
      let id = url.searchParams.get("id") ?? "";
      let expectedVersion: number | undefined = url.searchParams.has(
        "expectedVersion",
      )
        ? Number(url.searchParams.get("expectedVersion"))
        : undefined;

      if (!teamId || !id) {
        const contentType = request.headers.get("content-type") ?? "";
        if (contentType.toLowerCase().includes("application/json")) {
          const body = await parseJsonObject(request);
          if (!teamId && typeof body.teamId === "string") {
            teamId = body.teamId;
          }
          if (!id && typeof body.id === "string") {
            id = body.id;
          }
          if (
            expectedVersion === undefined &&
            typeof body.expectedVersion === "number"
          ) {
            expectedVersion = body.expectedVersion;
          }
        }
      }

      const actor = await authenticate(request, teamId, DELETE_ROLES);
      const result = await getService().delete(actor, {
        id,
        teamId,
        expectedVersion,
      });

      return jsonResponse(
        {
          featureId: FEATURE_ID,
          ...result,
        },
        200,
      );
    } catch (err) {
      return handleRouteError(err);
    }
  }

  return {
    GET,
    POST,
    PATCH,
    DELETE,
  };
}
