import { ZodError } from "zod";

import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import {
  createSseProgressResponse,
  EnvConfigError,
} from "@/lib/api/v2/docusend-env";
import {
  WhiteLabelDomainError,
  WhiteLabelDomainService,
} from "@/lib/white-label-domains";

export interface WhiteLabelDomainHandlerDeps {
  service?: WhiteLabelDomainService;
  authDeps?: Partial<AuthDependencies>;
}

function wantsSseStream(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  if (accept.toLowerCase().includes("text/event-stream")) {
    return true;
  }
  try {
    const url = new URL(request.url);
    return url.searchParams.get("stream") === "true";
  } catch {
    return false;
  }
}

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

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new WhiteLabelDomainError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new WhiteLabelDomainError(
      400,
      "INVALID_JSON_OBJECT",
      "Request body must be a JSON object.",
    );
  }
  return parsed as Record<string, unknown>;
}

function handleError(err: unknown): Response {
  if (err instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: {
          code: err.code,
          message: err.message,
        },
      },
      err.httpStatus,
    );
  }

  if (err instanceof ZodError) {
    return jsonResponse(
      {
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

  if (err instanceof WhiteLabelDomainError) {
    const extraHeaders: Record<string, string> = {};
    if (
      err.httpStatus === 429 &&
      typeof err.details?.retryAfterSec === "number"
    ) {
      extraHeaders["retry-after"] = String(err.details.retryAfterSec);
    }
    return jsonResponse(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
      },
      err.httpStatus,
      extraHeaders,
    );
  }

  if (err instanceof EnvConfigError) {
    return jsonResponse(
      {
        error: {
          code: err.code,
          message: err.message,
        },
      },
      err.httpStatus,
    );
  }

  const message =
    err instanceof Error ? err.message : "Unexpected internal server error.";
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message,
      },
    },
    500,
  );
}

export function createWhiteLabelDomainRouteHandlers(
  deps: WhiteLabelDomainHandlerDeps = {},
) {
  const service = deps.service ?? new WhiteLabelDomainService();

  async function GET(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const teamId = url.searchParams.get("teamId")?.trim() ?? "";
      const ctx = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
        deps: deps.authDeps,
      });

      const query: Record<string, unknown> = { teamId };
      const id = url.searchParams.get("id");
      const status = url.searchParams.get("status");
      const hostname = url.searchParams.get("hostname");
      if (id) query.id = id;
      if (status) query.status = status;
      if (hostname) query.hostname = hostname;

      const result = await service.listDomains(ctx, query);
      if (wantsSseStream(request)) {
        return createSseProgressResponse(result.sseFrames, 200);
      }

      return jsonResponse(
        {
          domains: result.domains,
          cloudEvent: result.event,
        },
        200,
      );
    } catch (err) {
      return handleError(err);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const body = await parseJsonBody(request);
      const teamId =
        typeof body.teamId === "string" && body.teamId.trim()
          ? body.teamId.trim()
          : (url.searchParams.get("teamId")?.trim() ?? "");

      const ctx = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: deps.authDeps,
      });

      const headerIdempotencyKey =
        request.headers.get("idempotency-key")?.trim() || undefined;

      const result = await service.createDomain(ctx, {
        ...body,
        teamId,
        idempotencyKey:
          typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
            ? body.idempotencyKey.trim()
            : headerIdempotencyKey,
      });

      const status = result.idempotentReplay ? 200 : 201;
      if (wantsSseStream(request)) {
        return createSseProgressResponse(result.sseFrames, status);
      }

      return jsonResponse(
        {
          domain: result.domain,
          idempotentReplay: result.idempotentReplay,
          cloudEvent: result.event,
        },
        status,
      );
    } catch (err) {
      return handleError(err);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const body = await parseJsonBody(request);
      const teamId =
        typeof body.teamId === "string" && body.teamId.trim()
          ? body.teamId.trim()
          : (url.searchParams.get("teamId")?.trim() ?? "");

      const ctx = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: deps.authDeps,
      });

      const result = await service.updateDomain(ctx, {
        ...body,
        teamId,
      });

      if (wantsSseStream(request)) {
        return createSseProgressResponse(result.sseFrames, 200);
      }

      return jsonResponse(
        {
          domain: result.domain,
          cloudEvent: result.event,
        },
        200,
      );
    } catch (err) {
      return handleError(err);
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

      const teamId =
        typeof body.teamId === "string" && body.teamId.trim()
          ? body.teamId.trim()
          : (url.searchParams.get("teamId")?.trim() ?? "");
      const id =
        typeof body.id === "string" && body.id.trim()
          ? body.id.trim()
          : (url.searchParams.get("id")?.trim() ?? "");
      const versionParam = url.searchParams.get("version");
      const version =
        typeof body.version === "number"
          ? body.version
          : versionParam !== null
            ? Number(versionParam)
            : undefined;

      const ctx = await requireTeamAuth({
        request,
        teamId,
        allowedRoles: ["ADMIN", "MANAGER"],
        deps: deps.authDeps,
      });

      const result = await service.deleteDomain(ctx, {
        teamId,
        id,
        ...(version !== undefined && !Number.isNaN(version) ? { version } : {}),
      });

      if (wantsSseStream(request)) {
        return createSseProgressResponse(result.sseFrames, 200);
      }

      return jsonResponse(
        {
          deleted: result.deleted,
          id: result.id,
          teamId: result.teamId,
          cloudEvent: result.event,
        },
        200,
      );
    } catch (err) {
      return handleError(err);
    }
  }

  return { GET, POST, PATCH, DELETE };
}
