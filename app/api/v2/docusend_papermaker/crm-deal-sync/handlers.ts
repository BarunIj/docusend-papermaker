import { z } from "zod";
import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  CRM_PROVIDERS,
  CrmDealSyncError,
  type CrmDealSyncService,
  getDefaultCrmDealSyncService,
  SYNC_DIRECTIONS,
  SYNC_STATUSES,
} from "@/lib/crm-deal-sync";

const NO_STORE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

const listQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  provider: z.enum(CRM_PROVIDERS).optional(),
  status: z.enum(SYNC_STATUSES).optional(),
  dealId: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const postBodySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  provider: z.enum(CRM_PROVIDERS).optional(),
  dealId: z.string().trim().min(1, "dealId is required").max(128),
  contactEmail: z
    .string()
    .trim()
    .email("Valid contactEmail is required")
    .max(320),
  dealStage: z.string().trim().min(1, "dealStage is required").max(64),
  syncDirection: z.enum(SYNC_DIRECTIONS).optional(),
  piiFields: z.record(z.string(), z.unknown()).optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

const patchBodySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  id: z.string().trim().min(1, "id is required"),
  version: z.number().int().min(1, "version must be a positive integer"),
  dealStage: z.string().trim().min(1).max(64).optional(),
  syncDirection: z.enum(SYNC_DIRECTIONS).optional(),
  status: z.enum(SYNC_STATUSES).optional(),
  piiFields: z.record(z.string(), z.unknown()).optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

const deleteQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  id: z.string().trim().min(1, "id is required"),
});

export interface CrmDealSyncHandlerDeps {
  service?: CrmDealSyncService;
  authDeps?: Partial<AuthDependencies>;
}

function jsonResponse(
  body: Record<string, unknown>,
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
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
    );
  }
  if (error instanceof CrmDealSyncError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
      extraHeaders,
    );
  }
  if (error instanceof z.ZodError) {
    return jsonResponse(
      {
        error: "Validation failed",
        code: "VALIDATION_ERROR",
        issues: error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      400,
    );
  }
  return jsonResponse(
    {
      error: "Internal server error",
      code: "INTERNAL_ERROR",
    },
    500,
  );
}

export async function handleGetCrmDealSync(
  request: Request,
  deps: CrmDealSyncHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listQuerySchema.parse({
      teamId: url.searchParams.get("teamId") ?? "",
      provider: url.searchParams.get("provider") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      dealId: url.searchParams.get("dealId") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultCrmDealSyncService();
    const result = await service.listRecords({
      teamId: auth.teamId,
      provider: parsed.provider,
      status: parsed.status,
      dealId: parsed.dealId,
      limit: parsed.limit,
    });

    return jsonResponse(
      {
        teamId: auth.teamId,
        degraded: result.degraded,
        count: result.records.length,
        records: result.records,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostCrmDealSync(
  request: Request,
  deps: CrmDealSyncHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await request.text();
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return jsonResponse(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        400,
      );
    }

    const parsed = postBodySchema.parse(parsedJson);
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const headerIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() || undefined;
    const effectiveIdempotencyKey =
      parsed.idempotencyKey ?? headerIdempotencyKey;

    const service = deps.service ?? getDefaultCrmDealSyncService();
    const webhookSignature = request.headers.get("x-crm-webhook-signature");

    const result = webhookSignature
      ? await service.processInboundWebhook({
          teamId: auth.teamId,
          actorId: auth.userId,
          rawBody,
          signatureHeader: webhookSignature,
          provider: parsed.provider,
          dealId: parsed.dealId,
          contactEmail: parsed.contactEmail,
          dealStage: parsed.dealStage,
          piiFields: parsed.piiFields,
          idempotencyKey: effectiveIdempotencyKey,
        })
      : await service.upsertDealContactSync({
          teamId: auth.teamId,
          actorId: auth.userId,
          provider: parsed.provider,
          dealId: parsed.dealId,
          contactEmail: parsed.contactEmail,
          dealStage: parsed.dealStage,
          syncDirection: parsed.syncDirection,
          piiFields: parsed.piiFields,
          idempotencyKey: effectiveIdempotencyKey,
        });

    return jsonResponse(
      {
        record: result.record,
        deduplicated: result.deduplicated,
        redactedFields: result.redactedFields,
        degraded: result.degraded,
        cloudEvent: result.cloudEvent,
        usageEventId: result.usageEvent.id,
      },
      result.deduplicated ? 200 : 201,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatchCrmDealSync(
  request: Request,
  deps: CrmDealSyncHandlerDeps = {},
): Promise<Response> {
  try {
    const rawBody = await request.text();
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return jsonResponse(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        400,
      );
    }

    const parsed = patchBodySchema.parse(parsedJson);
    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const headerIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() || undefined;
    const service = deps.service ?? getDefaultCrmDealSyncService();

    const result = await service.updateDealContactSync({
      teamId: auth.teamId,
      actorId: auth.userId,
      id: parsed.id,
      expectedVersion: parsed.version,
      dealStage: parsed.dealStage,
      syncDirection: parsed.syncDirection,
      status: parsed.status,
      piiFields: parsed.piiFields,
      idempotencyKey: parsed.idempotencyKey ?? headerIdempotencyKey,
    });

    return jsonResponse(
      {
        record: result.record,
        redactedFields: result.redactedFields,
        degraded: result.degraded,
        cloudEvent: result.cloudEvent,
        usageEventId: result.usageEvent.id,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeleteCrmDealSync(
  request: Request,
  deps: CrmDealSyncHandlerDeps = {},
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = deleteQuerySchema.parse({
      teamId: url.searchParams.get("teamId") ?? "",
      id: url.searchParams.get("id") ?? "",
    });

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps.authDeps,
    });

    const service = deps.service ?? getDefaultCrmDealSyncService();
    const result = await service.deleteDealContactSync({
      teamId: auth.teamId,
      actorId: auth.userId,
      id: parsed.id,
    });

    return jsonResponse(
      {
        deleted: result.deleted,
        id: parsed.id,
        cloudEvent: result.cloudEvent,
      },
      200,
    );
  } catch (error) {
    return handleError(error);
  }
}
