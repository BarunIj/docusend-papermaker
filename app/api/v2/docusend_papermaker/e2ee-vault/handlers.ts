import { ZodError } from "zod";
import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import { PrismaE2eeVaultRepository } from "@/lib/e2ee-vault/repository";
import {
  createVaultEntryBodySchema,
  deleteVaultEntrySchema,
  listVaultEntriesQuerySchema,
  patchVaultEntryBodySchema,
} from "@/lib/e2ee-vault/schema";
import {
  E2eeVaultService,
  E2eeVaultServiceError,
} from "@/lib/e2ee-vault/service";
import { FEATURE_ID } from "@/lib/e2ee-vault/types";

export interface E2eeVaultHandlerDeps {
  service?: E2eeVaultService;
  authDeps?: Partial<AuthDependencies>;
}

let defaultServiceSingleton: E2eeVaultService | null = null;

function getDefaultService(): E2eeVaultService {
  if (!defaultServiceSingleton) {
    defaultServiceSingleton = new E2eeVaultService(
      new PrismaE2eeVaultRepository(),
    );
  }
  return defaultServiceSingleton;
}

function buildJsonResponse(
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

async function parseJsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new E2eeVaultServiceError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new E2eeVaultServiceError(
      400,
      "INVALID_JSON_OBJECT",
      "Request body must be a JSON object.",
    );
  }
  return raw as Record<string, unknown>;
}

export function handleVaultRouteError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return buildJsonResponse(
      {
        featureId: FEATURE_ID,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.httpStatus,
    );
  }

  if (error instanceof E2eeVaultServiceError) {
    const extraHeaders: Record<string, string> = {};
    if (error.httpStatus === 429 && error.retryAfterSec !== undefined) {
      extraHeaders["Retry-After"] = String(error.retryAfterSec);
    }
    return buildJsonResponse(
      {
        featureId: FEATURE_ID,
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

  if (error instanceof ZodError) {
    return buildJsonResponse(
      {
        featureId: FEATURE_ID,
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

  if (error instanceof EnvConfigError) {
    return buildJsonResponse(
      {
        featureId: FEATURE_ID,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      500,
    );
  }

  return buildJsonResponse(
    {
      featureId: FEATURE_ID,
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message:
          "An unexpected error occurred while processing the vault request.",
      },
    },
    500,
  );
}

export async function handleGet(
  request: Request,
  deps?: E2eeVaultHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listVaultEntriesQuerySchema.parse({
      teamId: url.searchParams.get("teamId") ?? "",
      vaultId: url.searchParams.get("vaultId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
      offset: url.searchParams.get("offset") ?? undefined,
    });

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultService();
    const result = await service.listEntries(auth, parsed);

    return buildJsonResponse(
      {
        featureId: FEATURE_ID,
        items: result.items,
        total: result.total,
        limit: result.limit,
        offset: result.offset,
      },
      200,
    );
  } catch (error) {
    return handleVaultRouteError(error);
  }
}

export async function handlePost(
  request: Request,
  deps?: E2eeVaultHandlerDeps,
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const headerIdempotencyKey = request.headers.get("idempotency-key")?.trim();
    const mergedBody = {
      ...body,
      idempotencyKey:
        typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
          ? body.idempotencyKey
          : headerIdempotencyKey,
    };

    const parsed = createVaultEntryBodySchema.parse(mergedBody);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultService();
    const result = await service.createEntry(auth, {
      ...parsed,
      createdByUserId: auth.userId,
    });

    return buildJsonResponse(
      {
        featureId: FEATURE_ID,
        data: result.record,
        idempotentReplay: result.idempotentReplay,
        event: result.event,
      },
      result.idempotentReplay ? 200 : 201,
    );
  } catch (error) {
    return handleVaultRouteError(error);
  }
}

export async function handlePatch(
  request: Request,
  deps?: E2eeVaultHandlerDeps,
): Promise<Response> {
  try {
    const body = await parseJsonBody(request);
    const parsed = patchVaultEntryBodySchema.parse(body);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultService();
    const result = await service.updateEntry(auth, parsed);

    return buildJsonResponse(
      {
        featureId: FEATURE_ID,
        data: result.record,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleVaultRouteError(error);
  }
}

export async function handleDelete(
  request: Request,
  deps?: E2eeVaultHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    let bodyPayload: Record<string, unknown> = {};
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.toLowerCase().includes("application/json")) {
      bodyPayload = await parseJsonBody(request);
    }

    const parsed = deleteVaultEntrySchema.parse({
      id: bodyPayload.id ?? url.searchParams.get("id") ?? "",
      teamId: bodyPayload.teamId ?? url.searchParams.get("teamId") ?? "",
      expectedVersion:
        bodyPayload.expectedVersion ??
        url.searchParams.get("expectedVersion") ??
        undefined,
    });

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultService();
    const result = await service.deleteEntry(auth, parsed);

    return buildJsonResponse(
      {
        featureId: FEATURE_ID,
        deleted: result.deleted,
        id: result.id,
        teamId: result.teamId,
        vaultId: result.vaultId,
        event: result.event,
      },
      200,
    );
  } catch (error) {
    return handleVaultRouteError(error);
  }
}
