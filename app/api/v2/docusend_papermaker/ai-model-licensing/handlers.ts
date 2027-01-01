import { z } from "zod";
import {
  AiModelLicensingError,
  AiModelLicensingService,
  AUDIT_STATUSES,
  DEPLOYMENT_TIERS,
  PrismaAiModelLicensingRepository,
  RateLimitError,
  type JsonObject,
} from "@/lib/ai-model-licensing";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";

const getQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required."),
  auditId: z.string().trim().min(1).optional(),
  status: z.enum(AUDIT_STATUSES).optional(),
  modelId: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  includeEvents: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

const createBodySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required."),
  modelId: z.string().trim().min(1, "modelId is required.").max(200),
  modality: z.string().trim().min(1, "modality is required.").max(100),
  weightLicense: z
    .string()
    .trim()
    .min(1, "weightLicense is required.")
    .max(120),
  deploymentTier: z.enum(DEPLOYMENT_TIERS).default("BALANCED_L40S"),
  vramGb: z.number().finite().positive().max(2048),
  docsPerHour: z.number().finite().positive().max(1_000_000).optional(),
  pricePer1kDocsUsd: z.number().finite().positive().max(10_000).optional(),
  auditMetadataJson: z.record(z.unknown()).optional(),
});

const patchBodySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required."),
  id: z.string().trim().min(1, "id is required."),
  expectedVersion: z.number().int().positive("expectedVersion must be >= 1."),
  modelId: z.string().trim().min(1).max(200).optional(),
  modality: z.string().trim().min(1).max(100).optional(),
  weightLicense: z.string().trim().min(1).max(120).optional(),
  deploymentTier: z.enum(DEPLOYMENT_TIERS).optional(),
  vramGb: z.number().finite().positive().max(2048).optional(),
  status: z.enum(AUDIT_STATUSES).optional(),
  docsPerHour: z.number().finite().positive().max(1_000_000).optional(),
  pricePer1kDocsUsd: z.number().finite().positive().max(10_000).optional(),
  auditMetadataJson: z.record(z.unknown()).optional(),
});

const deleteQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required."),
  id: z.string().trim().min(1, "id is required."),
});

const BASE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...BASE_HEADERS,
      ...(extraHeaders ?? {}),
    },
  });
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(error.httpStatus, {
      error: error.code,
      message: error.message,
    });
  }
  if (error instanceof RateLimitError) {
    return jsonResponse(
      error.httpStatus,
      {
        error: error.code,
        message: error.message,
        details: error.details,
      },
      { "Retry-After": String(error.retryAfterSeconds) },
    );
  }
  if (error instanceof AiModelLicensingError) {
    return jsonResponse(error.httpStatus, {
      error: error.code,
      message: error.message,
      details: error.details,
    });
  }
  if (error instanceof z.ZodError) {
    return jsonResponse(400, {
      error: "VALIDATION_ERROR",
      message: "Invalid request payload.",
      issues: error.issues,
    });
  }
  return jsonResponse(500, {
    error: "INTERNAL_SERVER_ERROR",
    message:
      error instanceof Error ? error.message : "An unexpected error occurred.",
  });
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new AiModelLicensingError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

let defaultServiceSingleton: AiModelLicensingService | null = null;

function getDefaultService(): AiModelLicensingService {
  if (!defaultServiceSingleton) {
    defaultServiceSingleton = new AiModelLicensingService({
      repository: new PrismaAiModelLicensingRepository(),
    });
  }
  return defaultServiceSingleton;
}

export interface AiModelLicensingHandlerDeps {
  service?: AiModelLicensingService;
  authDeps?: Partial<AuthDependencies>;
}

export function createAiModelLicensingHandlers(
  deps: AiModelLicensingHandlerDeps = {},
) {
  const resolveService = () => deps.service ?? getDefaultService();

  return {
    async GET(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const parsed = getQuerySchema.parse({
          teamId: url.searchParams.get("teamId") ?? "",
          auditId: url.searchParams.get("auditId") ?? undefined,
          status: url.searchParams.get("status") ?? undefined,
          modelId: url.searchParams.get("modelId") ?? undefined,
          limit: url.searchParams.get("limit") ?? undefined,
          includeEvents: url.searchParams.get("includeEvents") ?? undefined,
        });

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
          deps: deps.authDeps,
        });

        const service = resolveService();
        if (parsed.auditId) {
          const audit = await service.getAudit({
            teamId: auth.teamId,
            auditId: parsed.auditId,
          });
          const events = parsed.includeEvents
            ? await service.listUsageEvents({
                teamId: auth.teamId,
                auditId: audit.id,
                limit: parsed.limit,
              })
            : undefined;
          return jsonResponse(200, {
            audit,
            health: service.getTenantHealth(auth.teamId),
            ...(events ? { usageEvents: events } : {}),
          });
        }

        const result = await service.listAudits({
          teamId: auth.teamId,
          status: parsed.status,
          modelId: parsed.modelId,
          limit: parsed.limit,
        });
        const usageEvents = parsed.includeEvents
          ? await service.listUsageEvents({
              teamId: auth.teamId,
              limit: parsed.limit,
            })
          : undefined;

        return jsonResponse(200, {
          ...result,
          ...(usageEvents ? { usageEvents } : {}),
        });
      } catch (error) {
        return handleError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        const rawBody = await parseJsonBody(request);
        const parsed = createBodySchema.parse(rawBody);

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const idempotencyKey =
          request.headers.get("idempotency-key") ?? undefined;
        const service = resolveService();
        const result = await service.createAudit({
          teamId: auth.teamId,
          actorId: auth.userId,
          input: {
            modelId: parsed.modelId,
            modality: parsed.modality,
            weightLicense: parsed.weightLicense,
            deploymentTier: parsed.deploymentTier,
            vramGb: parsed.vramGb,
            docsPerHour: parsed.docsPerHour,
            pricePer1kDocsUsd: parsed.pricePer1kDocsUsd,
            auditMetadataJson: (parsed.auditMetadataJson ?? {}) as JsonObject,
          },
          idempotencyKey,
        });

        return jsonResponse(result.idempotentReplay ? 200 : 201, result);
      } catch (error) {
        return handleError(error);
      }
    },

    async PATCH(request: Request): Promise<Response> {
      try {
        const rawBody = await parseJsonBody(request);
        const parsed = patchBodySchema.parse(rawBody);

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const idempotencyKey =
          request.headers.get("idempotency-key") ?? undefined;
        const service = resolveService();
        const result = await service.updateAudit({
          teamId: auth.teamId,
          actorId: auth.userId,
          input: {
            id: parsed.id,
            expectedVersion: parsed.expectedVersion,
            modelId: parsed.modelId,
            modality: parsed.modality,
            weightLicense: parsed.weightLicense,
            deploymentTier: parsed.deploymentTier,
            vramGb: parsed.vramGb,
            status: parsed.status,
            docsPerHour: parsed.docsPerHour,
            pricePer1kDocsUsd: parsed.pricePer1kDocsUsd,
            auditMetadataJson: parsed.auditMetadataJson as
              JsonObject | undefined,
          },
          idempotencyKey,
        });

        return jsonResponse(200, result);
      } catch (error) {
        return handleError(error);
      }
    },

    async DELETE(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        let teamId = url.searchParams.get("teamId") ?? "";
        let id = url.searchParams.get("id") ?? "";

        if (!teamId || !id) {
          const contentType = request.headers.get("content-type") ?? "";
          if (contentType.includes("application/json")) {
            const rawBody = (await parseJsonBody(request)) as Record<
              string,
              unknown
            >;
            if (!teamId && typeof rawBody?.teamId === "string") {
              teamId = rawBody.teamId;
            }
            if (!id && typeof rawBody?.id === "string") {
              id = rawBody.id;
            }
          }
        }

        const parsed = deleteQuerySchema.parse({ teamId, id });

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN"],
          deps: deps.authDeps,
        });

        const service = resolveService();
        const result = await service.deleteAudit({
          teamId: auth.teamId,
          actorId: auth.userId,
          auditId: parsed.id,
        });

        return jsonResponse(200, result);
      } catch (error) {
        return handleError(error);
      }
    },
  };
}
