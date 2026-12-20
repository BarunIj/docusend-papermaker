import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  deleteInvestorPersonaMatchQuerySchema,
  createInvestorPersonaMatchSchema,
  listInvestorPersonaMatchesQuerySchema,
  updateInvestorPersonaMatchSchema,
} from "@/lib/investor-persona-matcher/schema";
import {
  InvestorPersonaMatcherService,
  InvestorPersonaServiceError,
} from "@/lib/investor-persona-matcher/service";

export interface InvestorPersonaRouteDeps {
  service?: InvestorPersonaMatcherService;
  authDeps?: Partial<AuthDependencies>;
}

const DEFAULT_SERVICE = new InvestorPersonaMatcherService();

function jsonResponse(
  body: unknown,
  status = 200,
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

function mapError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
    );
  }
  if (error instanceof InvestorPersonaServiceError) {
    const headers: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      headers["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
      headers,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: "Internal server error while processing investor persona match.",
      code: "INTERNAL_ERROR",
    },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export async function handleGet(
  request: Request,
  deps: InvestorPersonaRouteDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listInvestorPersonaMatchesQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      inviteDomain: url.searchParams.get("inviteDomain") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid query parameters.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.listMatches(parsed.data);
    return jsonResponse(result, 200);
  } catch (error) {
    return mapError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: InvestorPersonaRouteDeps = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    if (rawBody === null || typeof rawBody !== "object") {
      return jsonResponse(
        { error: "Request body must be valid JSON.", code: "INVALID_JSON" },
        400,
      );
    }

    const parsed = createInvestorPersonaMatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid request payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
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

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.createMatch(parsed.data, auth.userId);
    return jsonResponse(result, result.idempotentReplay ? 200 : 201);
  } catch (error) {
    return mapError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps: InvestorPersonaRouteDeps = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    if (rawBody === null || typeof rawBody !== "object") {
      return jsonResponse(
        { error: "Request body must be valid JSON.", code: "INVALID_JSON" },
        400,
      );
    }

    const parsed = updateInvestorPersonaMatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid update payload.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.updateMatch(parsed.data);
    return jsonResponse(result, 200);
  } catch (error) {
    return mapError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps: InvestorPersonaRouteDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = deleteInvestorPersonaMatchQuerySchema.safeParse({
      teamId: url.searchParams.get("teamId") ?? "",
      id: url.searchParams.get("id") ?? "",
    });
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "Invalid delete query parameters.",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    await requireTeamAuth({
      request,
      teamId: parsed.data.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? DEFAULT_SERVICE;
    const result = await service.deleteMatch(parsed.data);
    return jsonResponse(result, 200);
  } catch (error) {
    return mapError(error);
  }
}
