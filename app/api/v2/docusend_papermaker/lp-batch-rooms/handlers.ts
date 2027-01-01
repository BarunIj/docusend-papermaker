import { z } from "zod";
import {
  AuthGuardError,
  requireTeamAuth,
  type AuthDependencies,
} from "@/lib/api/v2/docusend-auth";
import {
  LpBatchRoomError,
  LpBatchRoomsService,
  MAX_LP_FANOUT_COUNT,
  PrismaLpBatchRoomsRepository,
  type LpBatchRoomStatus,
} from "@/lib/lp-batch-rooms";

const STATUS_VALUES = ["DRY_RUN", "VERIFIED", "COMMITTED", "FAILED"] as const;

const allocationInputSchema = z.object({
  lpId: z.string().trim().min(1).max(128),
  lpName: z.string().trim().min(1).max(200),
  lpEmail: z.string().trim().email().max(254),
  attachmentFileName: z.string().trim().min(1).max(255),
  attachmentSha256: z
    .string()
    .trim()
    .regex(
      /^[a-fA-F0-9]{64}$/,
      "attachmentSha256 must be a 64-char hex string",
    ),
  k1FormRef: z.string().trim().max(128).optional(),
  commitmentAmountUsd: z.number().nonnegative().optional(),
  coverNoteSubject: z.string().trim().max(240).optional(),
  coverNoteBody: z.string().trim().max(5000).optional(),
});

const getQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  runId: z.string().trim().min(1).optional(),
  status: z.enum(STATUS_VALUES).optional(),
  quarterLabel: z.string().trim().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const createPostSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required"),
    fundName: z.string().trim().min(1).max(200),
    quarterLabel: z.string().trim().min(1).max(64),
    csvPayload: z.string().min(1).max(2_000_000).optional(),
    allocations: z
      .array(allocationInputSchema)
      .min(1)
      .max(MAX_LP_FANOUT_COUNT)
      .optional(),
    idempotencyKey: z.string().trim().min(1).max(200).optional(),
  })
  .refine(
    (data) => Boolean(data.csvPayload) || Boolean(data.allocations?.length),
    {
      message: "Either csvPayload or allocations must be provided.",
    },
  );

const verifyActionSchema = z.object({
  action: z.literal("VERIFY_DRY_RUN"),
  teamId: z.string().trim().min(1),
  runId: z.string().trim().min(1),
  manifestChecksumHex: z
    .string()
    .trim()
    .regex(
      /^[a-fA-F0-9]{64}$/,
      "manifestChecksumHex must be a 64-char hex string",
    ),
  expectedVersion: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

const commitActionSchema = z.object({
  action: z.literal("COMMIT_FANOUT"),
  teamId: z.string().trim().min(1),
  runId: z.string().trim().min(1),
  manifestChecksumHex: z
    .string()
    .trim()
    .regex(
      /^[a-fA-F0-9]{64}$/,
      "manifestChecksumHex must be a 64-char hex string",
    ),
  expectedVersion: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

const updateCoverNotesActionSchema = z.object({
  action: z.literal("UPDATE_COVER_NOTES"),
  teamId: z.string().trim().min(1),
  runId: z.string().trim().min(1),
  expectedVersion: z.number().int().positive(),
  coverNotes: z
    .array(
      z.object({
        lpId: z.string().trim().min(1).max(128),
        subject: z.string().trim().min(1).max(240),
        body: z.string().trim().min(1).max(5000),
      }),
    )
    .min(1)
    .max(MAX_LP_FANOUT_COUNT),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

const patchSchema = z.discriminatedUnion("action", [
  verifyActionSchema,
  commitActionSchema,
  updateCoverNotesActionSchema,
]);

const deleteSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  runId: z.string().trim().min(1, "runId is required"),
});

let defaultServiceInstance: LpBatchRoomsService | null = null;

function getDefaultService(): LpBatchRoomsService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = new LpBatchRoomsService({
      repository: new PrismaLpBatchRoomsRepository(),
    });
  }
  return defaultServiceInstance;
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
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
  if (error instanceof LpBatchRoomError) {
    return jsonResponse(
      {
        error: error.message,
        code: error.code,
        ...(error.details ? { details: error.details } : {}),
      },
      error.httpStatus,
    );
  }
  if (error instanceof z.ZodError) {
    return jsonResponse(
      {
        error: "Invalid request payload or query parameters.",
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
      error: "An unexpected internal error occurred.",
      code: "INTERNAL_ERROR",
    },
    500,
  );
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new LpBatchRoomError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

export interface LpBatchRoomsHandlerOptions {
  service?: LpBatchRoomsService;
  authDeps?: Partial<AuthDependencies>;
}

export function createLpBatchRoomsHandlers(
  options: LpBatchRoomsHandlerOptions = {},
) {
  const resolveService = () => options.service ?? getDefaultService();

  return {
    async GET(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const query = getQuerySchema.parse({
          teamId: url.searchParams.get("teamId") ?? "",
          runId: url.searchParams.get("runId") ?? undefined,
          status: url.searchParams.get("status") ?? undefined,
          quarterLabel: url.searchParams.get("quarterLabel") ?? undefined,
          limit: url.searchParams.get("limit") ?? undefined,
        });

        const auth = await requireTeamAuth({
          request,
          teamId: query.teamId,
          allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
          deps: options.authDeps,
        });

        const service = resolveService();
        if (query.runId) {
          const result = await service.getRun(auth.teamId, query.runId);
          return jsonResponse(result, 200);
        }

        const result = await service.listRuns({
          teamId: auth.teamId,
          status: query.status as LpBatchRoomStatus | undefined,
          quarterLabel: query.quarterLabel,
          limit: query.limit,
        });
        return jsonResponse(result, 200);
      } catch (error) {
        return handleError(error);
      }
    },

    async POST(request: Request): Promise<Response> {
      try {
        const rawBody = await parseJsonBody(request);
        const parsed = createPostSchema.parse(rawBody);
        const headerIdempotencyKey =
          request.headers.get("idempotency-key")?.trim() || undefined;

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: options.authDeps,
        });

        const service = resolveService();
        const result = await service.createDryRun({
          teamId: auth.teamId,
          actorId: auth.userId,
          fundName: parsed.fundName,
          quarterLabel: parsed.quarterLabel,
          csvPayload: parsed.csvPayload,
          allocations: parsed.allocations,
          idempotencyKey: parsed.idempotencyKey ?? headerIdempotencyKey,
        });

        return jsonResponse(result, result.deduplicated ? 200 : 201);
      } catch (error) {
        return handleError(error);
      }
    },

    async PATCH(request: Request): Promise<Response> {
      try {
        const rawBody = await parseJsonBody(request);
        const parsed = patchSchema.parse(rawBody);
        const headerIdempotencyKey =
          request.headers.get("idempotency-key")?.trim() || undefined;

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: options.authDeps,
        });

        const service = resolveService();
        if (parsed.action === "VERIFY_DRY_RUN") {
          const run = await service.verifyDryRun({
            teamId: auth.teamId,
            actorId: auth.userId,
            runId: parsed.runId,
            manifestChecksumHex: parsed.manifestChecksumHex,
            expectedVersion: parsed.expectedVersion,
            idempotencyKey: parsed.idempotencyKey ?? headerIdempotencyKey,
          });
          return jsonResponse({ run }, 200);
        }

        if (parsed.action === "COMMIT_FANOUT") {
          const result = await service.commitFanout({
            teamId: auth.teamId,
            actorId: auth.userId,
            runId: parsed.runId,
            manifestChecksumHex: parsed.manifestChecksumHex,
            expectedVersion: parsed.expectedVersion,
            idempotencyKey: parsed.idempotencyKey ?? headerIdempotencyKey,
          });
          return jsonResponse(result, 200);
        }

        const run = await service.updateCoverNotes({
          teamId: auth.teamId,
          actorId: auth.userId,
          runId: parsed.runId,
          expectedVersion: parsed.expectedVersion,
          coverNotes: parsed.coverNotes,
          idempotencyKey: parsed.idempotencyKey ?? headerIdempotencyKey,
        });
        return jsonResponse({ run }, 200);
      } catch (error) {
        return handleError(error);
      }
    },

    async DELETE(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url);
        const parsed = deleteSchema.parse({
          teamId: url.searchParams.get("teamId") ?? "",
          runId: url.searchParams.get("runId") ?? "",
        });

        const auth = await requireTeamAuth({
          request,
          teamId: parsed.teamId,
          allowedRoles: ["ADMIN", "MANAGER"],
          deps: options.authDeps,
        });

        const service = resolveService();
        const result = await service.deleteRun({
          teamId: auth.teamId,
          actorId: auth.userId,
          runId: parsed.runId,
        });
        return jsonResponse(result, 200);
      } catch (error) {
        return handleError(error);
      }
    },
  };
}
