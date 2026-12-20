import { ZodError } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  BrandedEmailService,
  BrandedEmailServiceError,
  R35_F26_FEATURE_ID,
  getDefaultBrandedEmailService,
} from "@/lib/branded-email";

export interface BrandedEmailHandlerDeps {
  service?: BrandedEmailService;
  authDeps?: Partial<AuthDependencies>;
}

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

function errorToResponse(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        featureId: R35_F26_FEATURE_ID,
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }
  if (error instanceof BrandedEmailServiceError) {
    const headers: Record<string, string> = {};
    if (
      error.httpStatus === 429 &&
      typeof error.details?.retryAfterSec === "number"
    ) {
      headers["retry-after"] = String(error.details.retryAfterSec);
    }
    return jsonResponse(
      {
        featureId: R35_F26_FEATURE_ID,
        error: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
      error.httpStatus,
      headers,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        featureId: R35_F26_FEATURE_ID,
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }
  if (error instanceof ZodError) {
    return jsonResponse(
      {
        featureId: R35_F26_FEATURE_ID,
        error: "VALIDATION_ERROR",
        message: "Request validation failed.",
        issues: error.issues,
      },
      400,
    );
  }
  return jsonResponse(
    {
      featureId: R35_F26_FEATURE_ID,
      error: "INTERNAL_SERVER_ERROR",
      message: "An unexpected error occurred.",
    },
    500,
  );
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new BrandedEmailServiceError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BrandedEmailServiceError(
      400,
      "INVALID_JSON",
      "Request body must be a JSON object.",
    );
  }
  return raw as Record<string, unknown>;
}

function resolveTeamIdFromRequest(
  request: Request,
  body?: Record<string, unknown>,
): string {
  const fromBody =
    body && typeof body.teamId === "string" ? body.teamId.trim() : "";
  if (fromBody) {
    return fromBody;
  }
  const url = new URL(request.url);
  return (url.searchParams.get("teamId") ?? "").trim();
}

export function createBrandedEmailHandlers(deps: BrandedEmailHandlerDeps = {}) {
  const getService = () => deps.service ?? getDefaultBrandedEmailService();

  async function GET(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const teamId = (url.searchParams.get("teamId") ?? "").trim();
      const actor = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
        deps: deps.authDeps,
      });

      const query: Record<string, unknown> = { teamId };
      const direction = url.searchParams.get("direction");
      if (direction) query.direction = direction;
      const status = url.searchParams.get("status");
      if (status) query.status = status;
      const senderDomain = url.searchParams.get("senderDomain");
      if (senderDomain) query.senderDomain = senderDomain;
      const limit = url.searchParams.get("limit");
      if (limit) query.limit = limit;

      const result = await getService().listDeliveries(actor, query);
      return jsonResponse(result, 200);
    } catch (error) {
      return errorToResponse(error);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const body = await parseJsonBody(request);
      const teamId = resolveTeamIdFromRequest(request, body);
      const actor = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
        deps: deps.authDeps,
      });

      const payload = { ...body, teamId: body.teamId ?? teamId };
      const result = await getService().dispatchDelivery(actor, payload);
      return jsonResponse(result, result.deduplicated ? 200 : 201);
    } catch (error) {
      return errorToResponse(error);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    try {
      const body = await parseJsonBody(request);
      const teamId = resolveTeamIdFromRequest(request, body);
      const actor = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: deps.authDeps,
      });

      const payload = { ...body, teamId: body.teamId ?? teamId };
      const result = await getService().updateDeliveryStatus(actor, payload);
      return jsonResponse(result, 200);
    } catch (error) {
      return errorToResponse(error);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      let body: Record<string, unknown> = {};
      const contentType = request.headers.get("content-type") ?? "";
      if (contentType.toLowerCase().includes("application/json")) {
        body = await parseJsonBody(request);
      }

      const teamId = resolveTeamIdFromRequest(request, body);
      const actor = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: deps.authDeps,
      });

      const id =
        typeof body.id === "string" && body.id.trim()
          ? body.id.trim()
          : (url.searchParams.get("id") ?? "").trim();

      let expectedVersion: number | undefined;
      if (typeof body.expectedVersion === "number") {
        expectedVersion = body.expectedVersion;
      } else {
        const versionParam = url.searchParams.get("expectedVersion");
        if (versionParam !== null && versionParam.trim() !== "") {
          expectedVersion = Number(versionParam);
        }
      }

      const result = await getService().deleteDelivery(actor, {
        teamId,
        id,
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      });
      return jsonResponse(result, 200);
    } catch (error) {
      return errorToResponse(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createBrandedEmailHandlers();

export const handleGet = defaultHandlers.GET;
export const handlePost = defaultHandlers.POST;
export const handlePatch = defaultHandlers.PATCH;
export const handleDelete = defaultHandlers.DELETE;
