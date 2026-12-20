import { z } from "zod";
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
  PitchPublishPipelineError,
  PitchPublishPipelineService,
  PrismaPitchPublishRepository,
} from "@/lib/pitch-publish-pipeline";

const sourceToolSchema = z.enum([
  "PRESENTON",
  "SLIDES_AI",
  "PPTX_IMPORT",
  "FIGMA_DECK",
  "API",
]);

const statusSchema = z.enum([
  "PUBLISHED",
  "DEGRADED",
  "ROLLED_BACK",
  "ARCHIVED",
]);

const listQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  pipelineId: z.string().trim().min(1).optional(),
  dataroomId: z.string().trim().min(1).optional(),
  status: statusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  includeUsage: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

const publishBodySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  dataroomId: z.string().trim().min(1, "dataroomId is required"),
  title: z.string().trim().min(1).max(160),
  linkSlug: z
    .string()
    .trim()
    .min(3)
    .max(64)
    .regex(
      /^[a-z0-9-]+$/,
      "linkSlug must be lowercase alphanumeric with hyphens",
    )
    .optional(),
  sourceTool: sourceToolSchema.optional(),
  bundlePayload: z.string().min(1, "bundlePayload is required"),
  teaserHighlight: z.string().trim().max(200).optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

const patchBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("ATOMIC_SWAP"),
    teamId: z.string().trim().min(1),
    pipelineId: z.string().trim().min(1),
    expectedVersion: z.number().int().min(1),
    title: z.string().trim().min(1).max(160).optional(),
    sourceTool: sourceToolSchema.optional(),
    bundlePayload: z.string().min(1, "bundlePayload is required"),
    teaserHighlight: z.string().trim().max(200).optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  }),
  z.object({
    action: z.literal("ROLLBACK"),
    teamId: z.string().trim().min(1),
    pipelineId: z.string().trim().min(1),
    expectedVersion: z.number().int().min(1),
    targetRevision: z.number().int().min(1),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  }),
  z.object({
    action: z.literal("UPDATE_METADATA"),
    teamId: z.string().trim().min(1),
    pipelineId: z.string().trim().min(1),
    expectedVersion: z.number().int().min(1),
    title: z.string().trim().min(1).max(160).optional(),
    teaserSummary: z.string().trim().min(1).max(400).optional(),
    status: statusSchema.optional(),
    linkSlug: z.string().trim().min(1).max(64).optional(),
  }),
]);

const deleteQueryOrBodySchema = z.object({
  teamId: z.string().trim().min(1),
  pipelineId: z.string().trim().min(1),
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export interface PitchPublishHandlerDeps {
  service?: PitchPublishPipelineService;
  authDeps?: Partial<AuthDependencies>;
}

let defaultServiceInstance: PitchPublishPipelineService | null = null;

function getDefaultService(): PitchPublishPipelineService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = new PitchPublishPipelineService({
      repository: new PrismaPitchPublishRepository(),
    });
  }
  return defaultServiceInstance;
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function wantsSseStream(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  if (accept.includes("text/event-stream")) {
    return true;
  }
  const url = new URL(request.url);
  return url.searchParams.get("stream") === "sse";
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new PitchPublishPipelineError(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
    );
  }
}

function handleError(error: unknown): Response {
  if (error instanceof AuthGuardError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (error instanceof z.ZodError) {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid request parameters.",
          issues: error.issues,
        },
      },
      400,
    );
  }
  if (error instanceof EnvConfigError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
    );
  }
  if (error instanceof PitchPublishPipelineError) {
    const extraHeaders =
      error.retryAfterSec !== undefined
        ? { "retry-after": String(error.retryAfterSec) }
        : undefined;
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.httpStatus,
      extraHeaders,
    );
  }
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
      },
    },
    500,
  );
}

export async function handleGetPitchPublish(
  request: Request,
  deps?: PitchPublishHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = listQuerySchema.parse({
      teamId: url.searchParams.get("teamId") ?? "",
      pipelineId: url.searchParams.get("pipelineId") ?? undefined,
      dataroomId: url.searchParams.get("dataroomId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
      includeUsage: url.searchParams.get("includeUsage") ?? undefined,
    });

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER", "MEMBER"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultService();
    if (parsed.pipelineId) {
      const pipeline = await service.getPipelineById(
        auth.teamId,
        parsed.pipelineId,
      );
      const usageEvents = parsed.includeUsage
        ? await service.listUsageEvents(auth.teamId, parsed.pipelineId)
        : undefined;
      return jsonResponse({
        pipeline,
        degraded: service.isTenantDegraded(auth.teamId),
        ...(usageEvents ? { usageEvents } : {}),
      });
    }

    const result = await service.listPipelines(auth.teamId, {
      dataroomId: parsed.dataroomId,
      status: parsed.status,
      limit: parsed.limit,
    });
    return jsonResponse(result);
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePostPitchPublish(
  request: Request,
  deps?: PitchPublishHandlerDeps,
): Promise<Response> {
  try {
    const raw = await readJsonBody(request);
    const parsed = publishBodySchema.parse(raw);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const headerIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() || undefined;
    const service = deps?.service ?? getDefaultService();
    const result = await service.publishPipeline({
      teamId: auth.teamId,
      actorId: auth.userId,
      dataroomId: parsed.dataroomId,
      title: parsed.title,
      linkSlug: parsed.linkSlug,
      sourceTool: parsed.sourceTool,
      bundlePayload: parsed.bundlePayload,
      teaserHighlight: parsed.teaserHighlight,
      idempotencyKey: parsed.idempotencyKey ?? headerIdempotencyKey,
    });

    const status = result.idempotentReplay ? 200 : 201;
    if (wantsSseStream(request)) {
      return createSseProgressResponse(result.sseFrames, status);
    }
    return jsonResponse(
      {
        pipeline: result.pipeline,
        cloudEvent: result.cloudEvent,
        idempotentReplay: result.idempotentReplay,
        usageEvent: result.usageEvent,
      },
      status,
    );
  } catch (error) {
    return handleError(error);
  }
}

export async function handlePatchPitchPublish(
  request: Request,
  deps?: PitchPublishHandlerDeps,
): Promise<Response> {
  try {
    const raw = await readJsonBody(request);
    const parsed = patchBodySchema.parse(raw);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN", "MANAGER"],
      deps: deps?.authDeps,
    });

    const headerIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() || undefined;
    const service = deps?.service ?? getDefaultService();

    if (parsed.action === "ATOMIC_SWAP") {
      const result = await service.atomicSwapRevision({
        teamId: auth.teamId,
        actorId: auth.userId,
        pipelineId: parsed.pipelineId,
        expectedVersion: parsed.expectedVersion,
        title: parsed.title,
        sourceTool: parsed.sourceTool,
        bundlePayload: parsed.bundlePayload,
        teaserHighlight: parsed.teaserHighlight,
        idempotencyKey: parsed.idempotencyKey ?? headerIdempotencyKey,
      });
      if (wantsSseStream(request)) {
        return createSseProgressResponse(result.sseFrames, 200);
      }
      return jsonResponse({
        pipeline: result.pipeline,
        cloudEvent: result.cloudEvent,
        idempotentReplay: result.idempotentReplay,
        usageEvent: result.usageEvent,
      });
    }

    if (parsed.action === "ROLLBACK") {
      const result = await service.rollbackRevision({
        teamId: auth.teamId,
        actorId: auth.userId,
        pipelineId: parsed.pipelineId,
        expectedVersion: parsed.expectedVersion,
        targetRevision: parsed.targetRevision,
        idempotencyKey: parsed.idempotencyKey ?? headerIdempotencyKey,
      });
      if (wantsSseStream(request)) {
        return createSseProgressResponse(result.sseFrames, 200);
      }
      return jsonResponse({
        pipeline: result.pipeline,
        cloudEvent: result.cloudEvent,
        idempotentReplay: result.idempotentReplay,
        usageEvent: result.usageEvent,
      });
    }

    const updated = await service.updateMetadata({
      teamId: auth.teamId,
      actorId: auth.userId,
      pipelineId: parsed.pipelineId,
      expectedVersion: parsed.expectedVersion,
      title: parsed.title,
      teaserSummary: parsed.teaserSummary,
      status: parsed.status,
      linkSlug: parsed.linkSlug,
    });
    return jsonResponse({ pipeline: updated });
  } catch (error) {
    return handleError(error);
  }
}

export async function handleDeletePitchPublish(
  request: Request,
  deps?: PitchPublishHandlerDeps,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const hasQueryIds =
      url.searchParams.has("teamId") || url.searchParams.has("pipelineId");
    const raw = hasQueryIds
      ? {
          teamId: url.searchParams.get("teamId") ?? "",
          pipelineId: url.searchParams.get("pipelineId") ?? "",
          expectedVersion: url.searchParams.get("expectedVersion") ?? undefined,
        }
      : await readJsonBody(request);
    const parsed = deleteQueryOrBodySchema.parse(raw);

    const auth = await requireTeamAuth({
      request,
      teamId: parsed.teamId,
      allowedRoles: ["ADMIN"],
      deps: deps?.authDeps,
    });

    const service = deps?.service ?? getDefaultService();
    const result = await service.deletePipeline({
      teamId: auth.teamId,
      actorId: auth.userId,
      pipelineId: parsed.pipelineId,
      expectedVersion: parsed.expectedVersion,
    });
    return jsonResponse(result, 200);
  } catch (error) {
    return handleError(error);
  }
}
