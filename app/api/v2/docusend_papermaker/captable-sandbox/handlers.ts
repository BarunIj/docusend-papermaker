import { z } from "zod";

import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import { EnvConfigError } from "@/lib/api/v2/docusend-env";
import {
  CapTableSandboxError,
  CapTableSandboxService,
  PrismaCapTableSandboxRepository,
} from "@/lib/captable-sandbox";

const jsonHeaders = (extra?: Record<string, string>): HeadersInit => ({
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  ...(extra ?? {}),
});

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: jsonHeaders(extraHeaders),
  });
}

const rangeSchema = z
  .object({
    min: z.number().finite(),
    max: z.number().finite(),
  })
  .refine((r) => r.min <= r.max, { message: "min must be <= max" });

const boundsOverrideSchema = z
  .object({
    preMoneyValuationUsd: rangeSchema.optional(),
    newInvestmentUsd: rangeSchema.optional(),
    optionPoolPct: rangeSchema.optional(),
    revenueGrowthPct: rangeSchema.optional(),
    grossMarginPct: rangeSchema.optional(),
  })
  .optional();

const getQuerySchema = z.object({
  teamId: z.string().min(1),
  id: z.string().min(1).optional(),
  dataroomId: z.string().min(1).optional(),
  status: z.enum(["ACTIVE", "ARCHIVED", "DELETED"]).optional(),
  includeUsage: z.enum(["true", "false"]).optional(),
  exportFormat: z.string().optional(),
});

const createBodySchema = z.object({
  action: z.literal("create").optional(),
  teamId: z.string().min(1),
  dataroomId: z.string().min(1),
  name: z.string().min(1).max(200),
  preMoneyValuationUsd: z.number().finite(),
  newInvestmentUsd: z.number().finite(),
  optionPoolPct: z.number().finite(),
  revenueGrowthPct: z.number().finite().optional(),
  grossMarginPct: z.number().finite().optional(),
  baseArrUsd: z.number().finite().positive().optional(),
  bounds: boundsOverrideSchema,
  allowRawSheetExport: z.boolean().optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

const simulateBodySchema = z.object({
  action: z.literal("simulate"),
  teamId: z.string().min(1),
  id: z.string().min(1),
  preMoneyValuationUsd: z.number().finite().optional(),
  newInvestmentUsd: z.number().finite().optional(),
  optionPoolPct: z.number().finite().optional(),
  revenueGrowthPct: z.number().finite().optional(),
  grossMarginPct: z.number().finite().optional(),
  baseArrUsd: z.number().finite().positive().optional(),
  requestRawSheetExport: z.boolean().optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

const postBodySchema = z.union([simulateBodySchema, createBodySchema]);

const patchBodySchema = z.object({
  teamId: z.string().min(1),
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  name: z.string().min(1).max(200).optional(),
  status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
  preMoneyValuationUsd: z.number().finite().optional(),
  newInvestmentUsd: z.number().finite().optional(),
  optionPoolPct: z.number().finite().optional(),
  revenueGrowthPct: z.number().finite().optional(),
  grossMarginPct: z.number().finite().optional(),
  baseArrUsd: z.number().finite().positive().optional(),
  bounds: boundsOverrideSchema,
  allowRawSheetExport: z.boolean().optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

const deleteQueryOrBodySchema = z.object({
  teamId: z.string().min(1),
  id: z.string().min(1),
});

let defaultServiceInstance: CapTableSandboxService | null = null;

function getDefaultService(): CapTableSandboxService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = new CapTableSandboxService({
      repository: new PrismaCapTableSandboxRepository(),
    });
  }
  return defaultServiceInstance;
}

export interface CapTableSandboxHandlerDeps {
  service?: CapTableSandboxService;
  authDeps?: Partial<AuthDependencies>;
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof CapTableSandboxError) {
    const extraHeaders: Record<string, string> = {};
    if (error.httpStatus === 429 && error.retryAfterSec !== undefined) {
      extraHeaders["retry-after"] = String(error.retryAfterSec);
    }
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
      extraHeaders,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse({ error: error.code, message: error.message }, 500);
  }
  if (error instanceof z.ZodError) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Invalid request payload or query parameters.",
        issues: error.issues,
      },
      400,
    );
  }
  return jsonResponse(
    {
      error: "INTERNAL_ERROR",
      message: error instanceof Error ? error.message : "Unexpected error.",
    },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new CapTableSandboxError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export function createCapTableSandboxHandlers(
  deps: CapTableSandboxHandlerDeps = {},
) {
  const resolveService = () => deps.service ?? getDefaultService();

  return {
    async GET(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const rawQuery = {
          teamId: url.searchParams.get("teamId") ?? "",
          id: url.searchParams.get("id") ?? undefined,
          dataroomId: url.searchParams.get("dataroomId") ?? undefined,
          status: url.searchParams.get("status") ?? undefined,
          includeUsage: url.searchParams.get("includeUsage") ?? undefined,
          exportFormat: url.searchParams.get("exportFormat") ?? undefined,
        };
        const parsed = getQuerySchema.parse(rawQuery);

        if (
          parsed.exportFormat &&
          ["xlsx", "xls", "csv", "raw"].includes(
            parsed.exportFormat.toLowerCase(),
          )
        ) {
          throw new CapTableSandboxError(
            403,
            "RAW_SHEET_EXPORT_FORBIDDEN",
            "Raw .xlsx spreadsheet export is strictly prohibited (0 raw sheet export policy).",
          );
        }

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
          deps: deps.authDeps,
        });

        const service = resolveService();
        if (parsed.id) {
          const view = await service.getModel(auth.teamId, parsed.id);
          const usageEvents =
            parsed.includeUsage === "true"
              ? await service.listUsageEvents(auth.teamId, parsed.id)
              : undefined;
          return jsonResponse({ ...view, usageEvents }, 200);
        }

        const list = await service.listModels(auth.teamId, {
          dataroomId: parsed.dataroomId,
          status: parsed.status,
        });
        const usageEvents =
          parsed.includeUsage === "true"
            ? await service.listUsageEvents(auth.teamId)
            : undefined;
        return jsonResponse({ ...list, usageEvents }, 200);
      } catch (error) {
        return handleError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        const body = await parseJsonBody(request);
        const parsed = postBodySchema.parse(body);

        const headerIdempotencyKey =
          request.headers.get("idempotency-key")?.trim() || undefined;

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles:
            parsed.action === "simulate"
              ? ["ADMIN", "MANAGER", "MEMBER"]
              : ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const service = resolveService();

        if (parsed.action === "simulate") {
          const result = await service.simulateScenario({
            teamId: auth.teamId,
            actorId: auth.userId,
            id: parsed.id,
            preMoneyValuationUsd: parsed.preMoneyValuationUsd,
            newInvestmentUsd: parsed.newInvestmentUsd,
            optionPoolPct: parsed.optionPoolPct,
            revenueGrowthPct: parsed.revenueGrowthPct,
            grossMarginPct: parsed.grossMarginPct,
            baseArrUsd: parsed.baseArrUsd,
            requestRawSheetExport: parsed.requestRawSheetExport,
            idempotencyKey: parsed.idempotencyKey ?? headerIdempotencyKey,
          });
          return jsonResponse(result, 200);
        }

        const idempotencyKey = parsed.idempotencyKey ?? headerIdempotencyKey;
        if (!idempotencyKey) {
          throw new CapTableSandboxError(
            400,
            "MISSING_IDEMPOTENCY_KEY",
            "Idempotency-Key header or idempotencyKey body field is required.",
          );
        }

        const created = await service.createModel({
          teamId: auth.teamId,
          actorId: auth.userId,
          dataroomId: parsed.dataroomId,
          name: parsed.name,
          preMoneyValuationUsd: parsed.preMoneyValuationUsd,
          newInvestmentUsd: parsed.newInvestmentUsd,
          optionPoolPct: parsed.optionPoolPct,
          revenueGrowthPct: parsed.revenueGrowthPct,
          grossMarginPct: parsed.grossMarginPct,
          baseArrUsd: parsed.baseArrUsd,
          bounds: parsed.bounds,
          allowRawSheetExport: parsed.allowRawSheetExport,
          idempotencyKey,
        });

        return jsonResponse(created, created.replayed ? 200 : 201);
      } catch (error) {
        return handleError(error);
      }
    },

    async PATCH(request: Request): Promise<Response> {
      try {
        const body = await parseJsonBody(request);
        const parsed = patchBodySchema.parse(body);

        const headerIdempotencyKey =
          request.headers.get("idempotency-key")?.trim() || undefined;

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const service = resolveService();
        const updated = await service.updateModel({
          teamId: auth.teamId,
          actorId: auth.userId,
          id: parsed.id,
          expectedVersion: parsed.expectedVersion,
          name: parsed.name,
          status: parsed.status,
          preMoneyValuationUsd: parsed.preMoneyValuationUsd,
          newInvestmentUsd: parsed.newInvestmentUsd,
          optionPoolPct: parsed.optionPoolPct,
          revenueGrowthPct: parsed.revenueGrowthPct,
          grossMarginPct: parsed.grossMarginPct,
          baseArrUsd: parsed.baseArrUsd,
          bounds: parsed.bounds,
          allowRawSheetExport: parsed.allowRawSheetExport,
          idempotencyKey: parsed.idempotencyKey ?? headerIdempotencyKey,
        });
        return jsonResponse(updated, 200);
      } catch (error) {
        return handleError(error);
      }
    },

    async DELETE(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const queryTeamId = url.searchParams.get("teamId");
        const queryId = url.searchParams.get("id");

        const rawInput =
          queryTeamId && queryId
            ? { teamId: queryTeamId, id: queryId }
            : await parseJsonBody(request);

        const parsed = deleteQueryOrBodySchema.parse(rawInput);

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const service = resolveService();
        const result = await service.deleteModel(auth.teamId, parsed.id);
        return jsonResponse(result, 200);
      } catch (error) {
        return handleError(error);
      }
    },
  };
}
