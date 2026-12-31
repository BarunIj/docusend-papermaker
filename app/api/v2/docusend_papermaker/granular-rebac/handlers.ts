import { ZodError } from "zod";

import {
  type AuthDependencies,
  AuthGuardError,
  type TeamMemberRole,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  type SseProgressFrame,
  createSseProgressResponse,
} from "@/lib/api/v2/docusend-env";
import {
  GranularRebacError,
  GranularRebacService,
  createGranularRebacSchema,
  deleteGranularRebacSchema,
  listGranularRebacQuerySchema,
  updateGranularRebacSchema,
} from "@/lib/granular-rebac";

const READ_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER", "MEMBER"];
const WRITE_ROLES: TeamMemberRole[] = ["ADMIN", "MANAGER"];

export interface GranularRebacHandlerDependencies {
  service?: GranularRebacService;
  authDeps?: Partial<AuthDependencies>;
}

function jsonNoStore(
  body: Record<string, unknown>,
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

function wantsSseStream(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  if (accept.toLowerCase().includes("text/event-stream")) {
    return true;
  }
  const url = new URL(request.url);
  const streamParam = url.searchParams.get("stream");
  return streamParam === "true" || streamParam === "1";
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new GranularRebacError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

function extractRawTeamIdFromBody(body: unknown): string {
  if (
    typeof body === "object" &&
    body !== null &&
    "teamId" in body &&
    typeof (body as { teamId?: unknown }).teamId === "string"
  ) {
    return (body as { teamId: string }).teamId.trim();
  }
  return "";
}

function handleRouteError(error: unknown): Response {
  if (error instanceof ZodError) {
    return jsonNoStore(
      {
        error: "VALIDATION_ERROR",
        message: "Request validation failed.",
        issues: error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
          code: issue.code,
        })),
      },
      400,
    );
  }

  if (error instanceof AuthGuardError) {
    return jsonNoStore(
      {
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }

  if (error instanceof GranularRebacError) {
    const extraHeaders: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      extraHeaders["retry-after"] = String(error.retryAfterSec);
    }
    return jsonNoStore(
      {
        error: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
      error.httpStatus,
      extraHeaders,
    );
  }

  if (error instanceof EnvConfigError) {
    return jsonNoStore(
      {
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }

  return jsonNoStore(
    {
      error: "INTERNAL_SERVER_ERROR",
      message:
        "An unexpected error occurred while processing the ReBAC request.",
    },
    500,
  );
}

export function createGranularRebacHandlers(
  deps?: GranularRebacHandlerDependencies,
) {
  const service = deps?.service ?? new GranularRebacService();
  const authDeps = deps?.authDeps;

  async function GET(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const rawParams: Record<string, string> = {};
      url.searchParams.forEach((value, key) => {
        rawParams[key] = value;
      });

      const rawTeamId = (rawParams.teamId ?? "").trim();
      if (!rawTeamId) {
        return jsonNoStore(
          {
            error: "VALIDATION_ERROR",
            message: "Query parameter teamId is required.",
          },
          400,
        );
      }

      const auth = await requireTeamAuth({
        request,
        teamId: rawTeamId,
        allowedRoles: READ_ROLES,
        deps: authDeps,
      });

      const query = listGranularRebacQuerySchema.parse(rawParams);
      const result = await service.listPolicies(query);

      if (wantsSseStream(request)) {
        const frames: SseProgressFrame[] = [
          {
            event: "progress",
            data: {
              stage: "authenticated",
              teamId: auth.teamId,
              role: auth.role,
              percent: 35,
            },
          },
          {
            event: "progress",
            data: {
              stage: "loaded",
              count: result.policies.length,
              evaluated: Boolean(result.evaluation),
              percent: 80,
            },
          },
          {
            event: "complete",
            data: {
              teamId: auth.teamId,
              policies: result.policies,
              ...(result.evaluation ? { evaluation: result.evaluation } : {}),
              percent: 100,
            },
          },
        ];
        return createSseProgressResponse(frames, 200);
      }

      return jsonNoStore(
        {
          teamId: auth.teamId,
          policies: result.policies,
          ...(result.evaluation ? { evaluation: result.evaluation } : {}),
        },
        200,
      );
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const rawBody = await parseJsonBody(request);
      const parsed = createGranularRebacSchema.parse(rawBody);

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.teamId,
        allowedRoles: WRITE_ROLES,
        deps: authDeps,
      });

      const mutation = await service.createPolicy(parsed, auth.userId);
      const status = mutation.idempotentReplay ? 200 : 201;

      if (wantsSseStream(request)) {
        const frames: SseProgressFrame[] = [
          {
            event: "progress",
            data: {
              stage: "validated",
              teamId: auth.teamId,
              percent: 40,
            },
          },
          {
            event: "complete",
            data: {
              policy: mutation.policy,
              idempotentReplay: mutation.idempotentReplay,
              signatureVerified: mutation.signatureVerified,
              cloudEvent: mutation.cloudEvent,
              percent: 100,
            },
          },
        ];
        return createSseProgressResponse(frames, status);
      }

      return jsonNoStore(
        {
          policy: mutation.policy,
          idempotentReplay: mutation.idempotentReplay,
          signatureVerified: mutation.signatureVerified,
          cloudEvent: mutation.cloudEvent,
        },
        status,
      );
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function PATCH(request: Request): Promise<Response> {
    try {
      const rawBody = await parseJsonBody(request);
      const parsed = updateGranularRebacSchema.parse(rawBody);

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.teamId,
        allowedRoles: WRITE_ROLES,
        deps: authDeps,
      });

      const mutation = await service.updatePolicy(parsed, auth.userId);

      if (wantsSseStream(request)) {
        const frames: SseProgressFrame[] = [
          {
            event: "progress",
            data: {
              stage: "updated",
              policyId: mutation.policy.id,
              version: mutation.policy.version,
              percent: 70,
            },
          },
          {
            event: "complete",
            data: {
              policy: mutation.policy,
              signatureVerified: mutation.signatureVerified,
              cloudEvent: mutation.cloudEvent,
              percent: 100,
            },
          },
        ];
        return createSseProgressResponse(frames, 200);
      }

      return jsonNoStore(
        {
          policy: mutation.policy,
          signatureVerified: mutation.signatureVerified,
          cloudEvent: mutation.cloudEvent,
        },
        200,
      );
    } catch (error) {
      return handleRouteError(error);
    }
  }

  async function DELETE(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      let rawInput: Record<string, unknown> = {};

      const queryTeamId = url.searchParams.get("teamId");
      const queryId = url.searchParams.get("id");
      const queryExpectedVersion = url.searchParams.get("expectedVersion");

      if (queryTeamId || queryId) {
        rawInput = {
          teamId: queryTeamId ?? "",
          id: queryId ?? "",
          ...(queryExpectedVersion
            ? { expectedVersion: Number(queryExpectedVersion) }
            : {}),
        };
      } else {
        const body = await parseJsonBody(request);
        if (typeof body === "object" && body !== null) {
          rawInput = body as Record<string, unknown>;
        } else {
          rawInput = { teamId: extractRawTeamIdFromBody(body) };
        }
      }

      const parsed = deleteGranularRebacSchema.parse(rawInput);

      const auth = await requireTeamAuth({
        request,
        teamId: parsed.teamId,
        allowedRoles: WRITE_ROLES,
        deps: authDeps,
      });

      const result = await service.deletePolicy(parsed, auth.userId);

      if (wantsSseStream(request)) {
        const frames: SseProgressFrame[] = [
          {
            event: "progress",
            data: {
              stage: "deleted",
              policyId: result.policy.id,
              percent: 80,
            },
          },
          {
            event: "complete",
            data: {
              deleted: result.deleted,
              policy: result.policy,
              cloudEvent: result.cloudEvent,
              percent: 100,
            },
          },
        ];
        return createSseProgressResponse(frames, 200);
      }

      return jsonNoStore(
        {
          deleted: result.deleted,
          policy: result.policy,
          cloudEvent: result.cloudEvent,
        },
        200,
      );
    } catch (error) {
      return handleRouteError(error);
    }
  }

  return { GET, POST, PATCH, DELETE };
}

const defaultHandlers = createGranularRebacHandlers();

export const handleGet = defaultHandlers.GET;
export const handlePost = defaultHandlers.POST;
export const handlePatch = defaultHandlers.PATCH;
export const handleDelete = defaultHandlers.DELETE;
