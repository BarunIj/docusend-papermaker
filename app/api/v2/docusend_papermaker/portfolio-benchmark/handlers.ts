import { z } from "zod";

import {
  type AuthDependencies,
  AuthGuardError,
  requireTeamAuth,
} from "@/lib/api/v2/docusend-auth";
import {
  COHORT_STATUSES,
  EnvConfigError,
  FUNDING_STAGES,
  PortfolioBenchmarkError,
  PortfolioBenchmarkService,
  PrismaPortfolioBenchmarkRepository,
} from "@/lib/portfolio-benchmark";

const NO_STORE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
} as const;

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: NO_STORE_HEADERS,
  });
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof PortfolioBenchmarkError) {
    return jsonResponse(
      {
        error: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
      error.httpStatus,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: error.code, message: error.message },
      error.httpStatus,
    );
  }
  if (error instanceof z.ZodError) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        message: "Invalid request payload.",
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
      error: "INTERNAL_SERVER_ERROR",
      message: "An unexpected error occurred.",
    },
    500,
  );
}

const getQuerySchema = z.object({
  teamId: z.string().trim().min(1),
  fundingStage: z.enum(FUNDING_STAGES).optional(),
  sector: z.string().trim().min(1).max(64).optional(),
  status: z.enum(COHORT_STATUSES).optional(),
});

const createCohortBodySchema = z.object({
  action: z.literal("create").optional(),
  teamId: z.string().trim().min(1),
  cohortName: z.string().trim().min(1).max(160),
  fundingStage: z.enum(FUNDING_STAGES),
  sector: z.string().trim().min(1).max(64),
  sampleSizeK: z.number().int().min(1).max(1_000_000),
  kAnonymityMin: z.number().int().min(1).max(10_000).optional(),
  medianSlideCount: z.number().int().min(1).max(500),
  medianDwellSeconds: z.number().int().min(1).max(86_400),
  p75DwellSeconds: z.number().int().min(1).max(86_400),
  closeRatePct: z.number().min(0).max(100),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

const compareRoomBodySchema = z.object({
  action: z.literal("compare"),
  teamId: z.string().trim().min(1),
  cohortId: z.string().trim().min(1),
  roomSlideCount: z.number().int().min(1).max(500),
  roomMedianDwellSeconds: z.number().int().min(1).max(86_400),
});

const postBodySchema = z.union([compareRoomBodySchema, createCohortBodySchema]);

const patchBodySchema = z.object({
  teamId: z.string().trim().min(1),
  id: z.string().trim().min(1),
  expectedVersion: z.number().int().min(1),
  cohortName: z.string().trim().min(1).max(160).optional(),
  fundingStage: z.enum(FUNDING_STAGES).optional(),
  sector: z.string().trim().min(1).max(64).optional(),
  sampleSizeK: z.number().int().min(1).max(1_000_000).optional(),
  status: z.enum(COHORT_STATUSES).optional(),
  medianSlideCount: z.number().int().min(1).max(500).optional(),
  medianDwellSeconds: z.number().int().min(1).max(86_400).optional(),
  p75DwellSeconds: z.number().int().min(1).max(86_400).optional(),
  closeRatePct: z.number().min(0).max(100).optional(),
});

const deleteSchema = z.object({
  teamId: z.string().trim().min(1),
  id: z.string().trim().min(1),
});

export interface PortfolioBenchmarkHandlerDeps {
  service?: PortfolioBenchmarkService;
  authDeps?: Partial<AuthDependencies>;
}

let defaultServiceInstance: PortfolioBenchmarkService | null = null;

function getDefaultService(): PortfolioBenchmarkService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = new PortfolioBenchmarkService({
      repository: new PrismaPortfolioBenchmarkRepository(),
    });
  }
  return defaultServiceInstance;
}

async function readJsonBody(request: Request): Promise<unknown> {
  const raw = await request.text();
  if (!raw.trim()) {
    throw new PortfolioBenchmarkError(
      400,
      "EMPTY_BODY",
      "Request body must be valid JSON.",
    );
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new PortfolioBenchmarkError(
      400,
      "INVALID_JSON",
      "Request body could not be parsed as JSON.",
    );
  }
}

export function createPortfolioBenchmarkHandlers(
  deps: PortfolioBenchmarkHandlerDeps = {},
) {
  const resolveService = () => deps.service ?? getDefaultService();

  return {
    async GET(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const query = getQuerySchema.parse({
          teamId: url.searchParams.get("teamId") ?? "",
          fundingStage: url.searchParams.get("fundingStage") ?? undefined,
          sector: url.searchParams.get("sector") ?? undefined,
          status: url.searchParams.get("status") ?? undefined,
        });

        const auth = await requireTeamAuth({
          request,
          teamId: query.teamId,
          allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
          deps: deps.authDeps,
        });

        const result = await resolveService().listCohorts(
          {
            teamId: auth.teamId,
            fundingStage: query.fundingStage,
            sector: query.sector,
            status: query.status,
          },
          auth.userId,
        );

        return jsonResponse(result, 200);
      } catch (error) {
        return handleError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        const rawBody = await readJsonBody(request);
        const parsed = postBodySchema.parse(rawBody);

        if (parsed.action === "compare") {
          const auth = await requireTeamAuth({
            request,
            teamId: parsed.teamId,
            allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
            deps: deps.authDeps,
          });
          const comparison = await resolveService().compareRoomAgainstCohort(
            auth.teamId,
            auth.userId,
            {
              cohortId: parsed.cohortId,
              roomSlideCount: parsed.roomSlideCount,
              roomMedianDwellSeconds: parsed.roomMedianDwellSeconds,
            },
          );
          return jsonResponse({ comparison }, 200);
        }

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const headerKey = request.headers.get("idempotency-key")?.trim();
        const { cohort, deduplicated } = await resolveService().createCohort(
          auth.teamId,
          auth.userId,
          {
            cohortName: parsed.cohortName,
            fundingStage: parsed.fundingStage,
            sector: parsed.sector,
            sampleSizeK: parsed.sampleSizeK,
            kAnonymityMin: parsed.kAnonymityMin,
            medianSlideCount: parsed.medianSlideCount,
            medianDwellSeconds: parsed.medianDwellSeconds,
            p75DwellSeconds: parsed.p75DwellSeconds,
            closeRatePct: parsed.closeRatePct,
            idempotencyKey: parsed.idempotencyKey ?? (headerKey || undefined),
          },
        );

        return jsonResponse({ cohort, deduplicated }, deduplicated ? 200 : 201);
      } catch (error) {
        return handleError(error);
      }
    },

    async PATCH(request: Request): Promise<Response> {
      try {
        const rawBody = await readJsonBody(request);
        const parsed = patchBodySchema.parse(rawBody);

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const cohort = await resolveService().updateCohort(
          auth.teamId,
          auth.userId,
          {
            id: parsed.id,
            expectedVersion: parsed.expectedVersion,
            cohortName: parsed.cohortName,
            fundingStage: parsed.fundingStage,
            sector: parsed.sector,
            sampleSizeK: parsed.sampleSizeK,
            status: parsed.status,
            medianSlideCount: parsed.medianSlideCount,
            medianDwellSeconds: parsed.medianDwellSeconds,
            p75DwellSeconds: parsed.p75DwellSeconds,
            closeRatePct: parsed.closeRatePct,
          },
        );

        return jsonResponse({ cohort }, 200);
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
          queryTeamId !== null && queryId !== null
            ? { teamId: queryTeamId, id: queryId }
            : await readJsonBody(request);

        const parsed = deleteSchema.parse(rawInput);

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: deps.authDeps,
        });

        const result = await resolveService().deleteCohort(
          auth.teamId,
          auth.userId,
          parsed.id,
        );

        return jsonResponse(result, 200);
      } catch (error) {
        return handleError(error);
      }
    },
  };
}
