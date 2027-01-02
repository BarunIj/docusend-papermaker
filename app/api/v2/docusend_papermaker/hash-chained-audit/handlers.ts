import { ZodError } from "zod";

import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  createHashChainedAuditSchema,
  deleteHashChainedAuditSchema,
  listHashChainedAuditQuerySchema,
  updateHashChainedAuditStatusSchema,
} from "@/lib/hash-chained-audit/schema";
import {
  type HashChainedAuditService,
  defaultHashChainedAuditService,
} from "@/lib/hash-chained-audit/service";
import { HashChainedAuditError } from "@/lib/hash-chained-audit/types";

export interface HashChainedAuditHandlerDeps {
  service?: HashChainedAuditService;
  authDeps?: Partial<AuthDependencies>;
}

const NO_STORE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

function jsonResponse(
  body: unknown,
  status: number,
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

function handleError(error: unknown): Response {
  if (error instanceof ZodError) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Request validation failed.",
        issues: error.issues,
      },
      400,
    );
  }
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }
  if (error instanceof HashChainedAuditError) {
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
      error.retryAfterSec
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
      },
      error.httpStatus,
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_SERVER_ERROR",
      message: "An unexpected error occurred.",
    },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new HashChainedAuditError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export async function handleGet(
  request: Request,
  deps: HashChainedAuditHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listHashChainedAuditQuerySchema.parse({
      teamId: url.searchParams.get("teamId") ?? "",
      dataroomId: url.searchParams.get("dataroomId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      export: url.searchParams.get("export") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });

    await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultHashChainedAuditService;
    const result = await service.listEntries(
      {
        teamId: parsed.teamId,
        dataroomId: parsed.dataroomId,
        status: parsed.status,
        limit: parsed.limit,
      },
      { includeExportBundle: parsed.export },
    );

    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePost(
  request: Request,
  deps: HashChainedAuditHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = createHashChainedAuditSchema.parse(rawBody);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultHashChainedAuditService;
    const result = await service.createEntry({
      teamId: auth.teamId,
      idempotencyKey: parsed.idempotencyKey,
      dataroomId: parsed.dataroomId,
      payloadJson: parsed.payloadJson,
      createdByUserId: auth.userId,
      status: parsed.status,
    });

    return jsonResponse(result, result.idempotentReplay ? 200 : 201);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps: HashChainedAuditHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await parseJsonBody(request);
    const parsed = updateHashChainedAuditStatusSchema.parse(rawBody);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultHashChainedAuditService;
    const result = await service.updateEntryStatus({
      id: parsed.id,
      teamId: auth.teamId,
      expectedVersion: parsed.version,
      status: parsed.status,
      actorUserId: auth.userId,
    });

    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps: HashChainedAuditHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const queryTeamId = url.searchParams.get("teamId");
    const queryId = url.searchParams.get("id");

    const rawBody =
      queryTeamId && queryId
        ? { teamId: queryTeamId, id: queryId }
        : await parseJsonBody(request);

    const parsed = deleteHashChainedAuditSchema.parse(rawBody);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? defaultHashChainedAuditService;
    const result = await service.deleteEntry({
      id: parsed.id,
      teamId: auth.teamId,
    });

    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
