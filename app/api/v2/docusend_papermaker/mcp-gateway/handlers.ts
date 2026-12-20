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
  getDefaultMcpGatewayService,
  McpGatewayError,
  McpGatewayService,
  type ListMcpInvocationsFilter,
  type McpApprovalStatus,
  type McpToolName,
} from "@/lib/mcp-gateway";

export interface McpGatewayHandlerDeps {
  service?: McpGatewayService;
  authDeps?: Partial<AuthDependencies>;
}

const NO_STORE_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

function jsonResponse(
  body: Record<string, unknown>,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...NO_STORE_HEADERS,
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
  return url.searchParams.get("stream") === "true";
}

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new McpGatewayError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new McpGatewayError(
      400,
      "INVALID_JSON_OBJECT",
      "Request body must be a JSON object.",
    );
  }
  return parsed as Record<string, unknown>;
}

function mapErrorToResponse(error: unknown): Response {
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

  if (error instanceof ZodError) {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
      },
      400,
    );
  }

  if (error instanceof McpGatewayError) {
    const extraHeaders =
      error.httpStatus === 429 && error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      error.httpStatus,
      extraHeaders,
    );
  }

  if (error instanceof EnvConfigError) {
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
        message: "An unexpected error occurred in the MCP gateway.",
      },
    },
    500,
  );
}

export async function handleGetMcpGateway(
  request: Request,
  deps?: McpGatewayHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const teamId = url.searchParams.get("teamId")?.trim() ?? "";

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultMcpGatewayService();
    const statusParam = url.searchParams.get("status")?.trim() || undefined;
    const toolNameParam = url.searchParams.get("toolName")?.trim() || undefined;
    const limitParam = url.searchParams.get("limit")?.trim() || undefined;

    const filter: ListMcpInvocationsFilter = {
      status: statusParam as McpApprovalStatus | undefined,
      toolName: toolNameParam as McpToolName | undefined,
      limit: limitParam !== undefined ? Number(limitParam) : undefined,
    };

    const invocations = await service.listInvocations(auth.teamId, filter);
    const toolSchemas = service.listToolSchemas();

    if (wantsSseStream(request)) {
      return createSseProgressResponse(
        [
          {
            event: "progress",
            data: {
              stage: "authenticated",
              teamId: auth.teamId,
              role: auth.role,
            },
          },
          {
            event: "complete",
            data: {
              teamId: auth.teamId,
              toolSchemas,
              invocations,
              count: invocations.length,
            },
          },
        ],
        200,
      );
    }

    return jsonResponse(
      {
        teamId: auth.teamId,
        actor: {
          userId: auth.userId,
          role: auth.role,
          authMethod: auth.authMethod,
        },
        toolSchemas,
        invocations,
        count: invocations.length,
      },
      200,
    );
  } catch (error) {
    return mapErrorToResponse(error);
  }
}

export async function handlePostMcpGateway(
  request: Request,
  deps?: McpGatewayHandlerDeps,
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const url = new URL(request.url);
    const teamId =
      typeof body.teamId === "string" && body.teamId.trim()
        ? body.teamId.trim()
        : (url.searchParams.get("teamId")?.trim() ?? "");

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultMcpGatewayService();
    const result = await service.createInvocation(
      {
        teamId: auth.teamId,
        idempotencyKey: body.idempotencyKey as string,
        toolName: body.toolName as McpToolName,
        args: body.args as Record<string, unknown>,
        capabilityToken: body.capabilityToken as string,
        reason: typeof body.reason === "string" ? body.reason : undefined,
      },
      auth.userId,
    );

    const statusCode = result.idempotentReplay ? 200 : 201;

    if (wantsSseStream(request)) {
      return createSseProgressResponse(
        [
          {
            event: "progress",
            data: {
              stage: "schema_and_capability_verified",
              toolName: result.invocation.toolName,
              idempotentReplay: result.idempotentReplay,
            },
          },
          {
            event: "complete",
            data: {
              invocation: result.invocation,
              idempotentReplay: result.idempotentReplay,
              event: result.event,
            },
          },
        ],
        statusCode,
      );
    }

    return jsonResponse(
      {
        invocation: result.invocation,
        idempotentReplay: result.idempotentReplay,
        event: result.event,
      },
      statusCode,
    );
  } catch (error) {
    return mapErrorToResponse(error);
  }
}

export async function handlePatchMcpGateway(
  request: Request,
  deps?: McpGatewayHandlerDeps,
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const url = new URL(request.url);
    const teamId =
      typeof body.teamId === "string" && body.teamId.trim()
        ? body.teamId.trim()
        : (url.searchParams.get("teamId")?.trim() ?? "");

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultMcpGatewayService();
    const result = await service.transitionApproval(
      {
        teamId: auth.teamId,
        id: body.id as string,
        expectedVersion: body.expectedVersion as number,
        action: body.action as "APPROVE" | "REJECT" | "EXECUTE",
        reviewerNote:
          typeof body.reviewerNote === "string" ? body.reviewerNote : undefined,
      },
      auth.userId,
    );

    if (wantsSseStream(request)) {
      return createSseProgressResponse(
        [
          {
            event: "progress",
            data: {
              stage: "approval_transition_applied",
              invocationId: result.invocation.id,
              approvalStatus: result.invocation.approvalStatus,
              version: result.invocation.version,
            },
          },
          {
            event: "complete",
            data: {
              invocation: result.invocation,
              event: result.event,
            },
          },
        ],
        200,
      );
    }

    return jsonResponse(
      {
        invocation: result.invocation,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return mapErrorToResponse(error);
  }
}

export async function handleDeleteMcpGateway(
  request: Request,
  deps?: McpGatewayHandlerDeps,
): Promise<Response> {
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
    const rawExpectedVersion =
      body.expectedVersion !== undefined
        ? body.expectedVersion
        : url.searchParams.get("expectedVersion");
    const expectedVersion =
      rawExpectedVersion !== null &&
      rawExpectedVersion !== undefined &&
      rawExpectedVersion !== ""
        ? Number(rawExpectedVersion)
        : undefined;

    const auth = await requireTeamAuth({
      request,
      teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultMcpGatewayService();
    const result = await service.deleteInvocation(
      {
        teamId: auth.teamId,
        id,
        expectedVersion,
      },
      auth.userId,
    );

    if (wantsSseStream(request)) {
      return createSseProgressResponse(
        [
          {
            event: "complete",
            data: {
              deletedId: result.deletedId,
              teamId: result.teamId,
              event: result.event,
            },
          },
        ],
        200,
      );
    }

    return jsonResponse(
      {
        deletedId: result.deletedId,
        teamId: result.teamId,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return mapErrorToResponse(error);
  }
}
