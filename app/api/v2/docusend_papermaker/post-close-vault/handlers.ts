import { z } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  PostCloseVaultError,
  PostCloseVaultService,
  PrismaPostCloseVaultRepository,
} from "@/lib/post-close-vault";

const NO_STORE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

const VaultStatusSchema = z.enum(["DRAFT", "ACTIVE", "SEALED", "ARCHIVED"]);
const StorageTierSchema = z.enum(["R2_COLD_ARCHIVE", "S3_GLACIER_DEEP"]);
const CovenantStatusSchema = z.enum([
  "COMPLIANT",
  "PENDING",
  "AT_RISK",
  "BREACHED",
]);
const EarnoutMilestoneStatusSchema = z.enum([
  "PENDING",
  "IN_PROGRESS",
  "ACHIEVED",
  "MISSED",
  "DISPUTED",
]);

const CovenantItemSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(240),
  description: z.string().max(1000).optional(),
  dueDate: z.string().max(64).optional(),
  owner: z.string().max(120).optional(),
  status: CovenantStatusSchema,
});

const EarnoutMilestoneSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(240),
  description: z.string().max(1000).optional(),
  targetAmountCents: z.number().int().nonnegative().optional(),
  currency: z.string().min(3).max(8).optional(),
  dueDate: z.string().max(64).optional(),
  status: EarnoutMilestoneStatusSchema,
  dependsOn: z.array(z.string().min(1).max(120)).default([]),
});

const GetQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128).optional(),
  dealId: z.string().min(1).max(128).optional(),
  status: VaultStatusSchema.optional(),
  storageTier: StorageTierSchema.optional(),
  includeEvents: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const PostBodySchema = z.object({
  teamId: z.string().min(1).max(128),
  dealId: z.string().min(1).max(128),
  title: z.string().min(1).max(240),
  status: VaultStatusSchema.optional(),
  storageTier: StorageTierSchema.optional(),
  wormSealed: z.boolean().optional(),
  wormRetentionUntil: z.string().min(1).max(64).optional(),
  closingBinderDigest: z.string().min(1).max(512),
  covenants: z.array(CovenantItemSchema).optional(),
  earnoutMilestones: z.array(EarnoutMilestoneSchema).optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

const PatchBodySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  title: z.string().min(1).max(240).optional(),
  status: VaultStatusSchema.optional(),
  storageTier: StorageTierSchema.optional(),
  wormSealed: z.boolean().optional(),
  wormRetentionUntil: z.string().min(1).max(64).optional(),
  closingBinderDigest: z.string().min(1).max(512).optional(),
  covenants: z.array(CovenantItemSchema).optional(),
  earnoutMilestones: z.array(EarnoutMilestoneSchema).optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

const DeleteBodySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

export interface PostCloseVaultHandlerDeps {
  service?: PostCloseVaultService;
  authDeps?: Partial<AuthDependencies>;
}

let defaultServiceInstance: PostCloseVaultService | null = null;

function getDefaultService(): PostCloseVaultService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = new PostCloseVaultService({
      repository: new PrismaPostCloseVaultRepository(),
    });
  }
  return defaultServiceInstance;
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
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof PostCloseVaultError) {
    const extraHeaders: Record<string, string> = {};
    if (error.retryAfterSec !== undefined) {
      extraHeaders["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
      error.httpStatus,
      extraHeaders,
    );
  }
  if (error instanceof z.ZodError) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Request validation failed.",
        issues: error.issues,
      },
      400,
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
    throw new PostCloseVaultError({
      code: "INVALID_JSON",
      httpStatus: 400,
      message: "Request body must be valid JSON.",
    });
  }
}

export function createPostCloseVaultHandlers(
  deps: PostCloseVaultHandlerDeps = {},
) {
  const resolveService = () => deps.service ?? getDefaultService();

  return {
    async GET(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const query = GetQuerySchema.parse({
          teamId: url.searchParams.get("teamId") ?? "",
          id: url.searchParams.get("id") ?? undefined,
          dealId: url.searchParams.get("dealId") ?? undefined,
          status: url.searchParams.get("status") ?? undefined,
          storageTier: url.searchParams.get("storageTier") ?? undefined,
          includeEvents: url.searchParams.get("includeEvents") ?? undefined,
          limit: url.searchParams.get("limit") ?? undefined,
        });

        await requireTeamAuth({
          request,
          teamId: query.teamId,
          allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
          deps: deps.authDeps,
        });

        const service = resolveService();
        if (query.id) {
          const vault = await service.getVault(query.teamId, query.id);
          const usageEvents = query.includeEvents
            ? await service.listUsageEvents(query.teamId, query.id)
            : undefined;
          return jsonResponse(
            {
              vault,
              degradedMode: service.isTenantDegraded(query.teamId),
              ...(usageEvents ? { usageEvents } : {}),
            },
            200,
          );
        }

        const vaults = await service.listVaults({
          teamId: query.teamId,
          dealId: query.dealId,
          status: query.status,
          storageTier: query.storageTier,
          limit: query.limit,
        });
        const usageEvents = query.includeEvents
          ? await service.listUsageEvents(query.teamId)
          : undefined;
        return jsonResponse(
          {
            vaults,
            degradedMode: service.isTenantDegraded(query.teamId),
            ...(usageEvents ? { usageEvents } : {}),
          },
          200,
        );
      } catch (error) {
        return handleError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        const rawBody = await parseJsonBody(request);
        const body = PostBodySchema.parse(rawBody);

        const auth = await requireTeamAuth({
          request,
          teamId: body.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const headerIdempotencyKey =
          request.headers.get("idempotency-key")?.trim() || undefined;
        const service = resolveService();
        const result = await service.createVault({
          teamId: auth.teamId,
          actorId: auth.userId,
          dealId: body.dealId,
          title: body.title,
          status: body.status,
          storageTier: body.storageTier,
          wormSealed: body.wormSealed,
          wormRetentionUntil: body.wormRetentionUntil,
          closingBinderDigest: body.closingBinderDigest,
          covenants: body.covenants,
          earnoutMilestones: body.earnoutMilestones,
          idempotencyKey: body.idempotencyKey ?? headerIdempotencyKey,
        });

        return jsonResponse(
          {
            vault: result.vault,
            deduplicated: result.deduplicated,
          },
          result.deduplicated ? 200 : 201,
        );
      } catch (error) {
        return handleError(error);
      }
    },

    async PATCH(request: Request): Promise<Response> {
      try {
        const rawBody = await parseJsonBody(request);
        const body = PatchBodySchema.parse(rawBody);

        const auth = await requireTeamAuth({
          request,
          teamId: body.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const headerIdempotencyKey =
          request.headers.get("idempotency-key")?.trim() || undefined;
        const service = resolveService();
        const vault = await service.updateVault({
          teamId: auth.teamId,
          actorId: auth.userId,
          id: body.id,
          expectedVersion: body.expectedVersion,
          title: body.title,
          status: body.status,
          storageTier: body.storageTier,
          wormSealed: body.wormSealed,
          wormRetentionUntil: body.wormRetentionUntil,
          closingBinderDigest: body.closingBinderDigest,
          covenants: body.covenants,
          earnoutMilestones: body.earnoutMilestones,
          idempotencyKey: body.idempotencyKey ?? headerIdempotencyKey,
        });

        return jsonResponse({ vault }, 200);
      } catch (error) {
        return handleError(error);
      }
    },

    async DELETE(request: Request): Promise<Response> {
      try {
        const rawBody = await parseJsonBody(request);
        const body = DeleteBodySchema.parse(rawBody);

        const auth = await requireTeamAuth({
          request,
          teamId: body.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const headerIdempotencyKey =
          request.headers.get("idempotency-key")?.trim() || undefined;
        const service = resolveService();
        const result = await service.deleteVault({
          teamId: auth.teamId,
          actorId: auth.userId,
          id: body.id,
          expectedVersion: body.expectedVersion,
          idempotencyKey: body.idempotencyKey ?? headerIdempotencyKey,
        });

        return jsonResponse(result, 200);
      } catch (error) {
        return handleError(error);
      }
    },
  };
}
