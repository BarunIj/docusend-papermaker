import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { computeOcrAuditChecksum } from "./crypto";
import {
  PrismaOcrIngestRepository,
  type OcrIngestRepository,
} from "./repository";
import {
  createOcrJobSchema,
  deleteOcrJobSchema,
  listOcrJobsQuerySchema,
  updateOcrJobSchema,
} from "./schema";
import {
  OCR_INGEST_EVENT_SOURCE,
  OCR_INGEST_EVENT_TYPE,
  OCR_INGEST_FEATURE_ID,
  OcrIngestServiceError,
  type CreateOcrJobInput,
  type CreateOcrJobResult,
  type DeleteOcrJobInput,
  type DeleteOcrJobResult,
  type EngineRoutingDecision,
  type EngineRoutingInput,
  type ListOcrJobsFilter,
  type OcrEngineTier,
  type OcrExtractionJobRecord,
  type OcrExtractionPayload,
  type OcrIngestCloudEvent,
  type OcrIngestEventData,
  type OcrJobStatus,
  type UpdateOcrJobInput,
  type UpdateOcrJobResult,
} from "./types";

const ENGINE_PROFILES: Record<
  OcrEngineTier,
  { estimatedMsPerPage: number; expectedConfidence: number }
> = {
  TESSERACT_CPU: { estimatedMsPerPage: 45, expectedConfidence: 0.91 },
  SURYA_FAST: { estimatedMsPerPage: 110, expectedConfidence: 0.95 },
  PADDLE_OCR: { estimatedMsPerPage: 165, expectedConfidence: 0.97 },
  MINICPM_V: { estimatedMsPerPage: 340, expectedConfidence: 0.99 },
};

const MULTI_SCRIPT_LANG_PREFIXES = new Set([
  "zh",
  "ja",
  "ko",
  "ar",
  "hi",
  "ru",
  "th",
  "he",
  "bn",
  "ta",
  "pa",
]);

function hasMultiScriptHint(languageHints: string[] = []): boolean {
  return languageHints.some((hint) => {
    const base = hint.trim().toLowerCase().split(/[-_]/)[0];
    return MULTI_SCRIPT_LANG_PREFIXES.has(base);
  });
}

export function selectOcrEngine(
  input: EngineRoutingInput,
): EngineRoutingDecision {
  if (input.preferredEngineTier) {
    const profile = ENGINE_PROFILES[input.preferredEngineTier];
    return {
      engineTier: input.preferredEngineTier,
      estimatedMsPerPage: profile.estimatedMsPerPage,
      expectedConfidence:
        input.confidenceScore !== undefined
          ? input.confidenceScore
          : profile.expectedConfidence,
      routingReason: `explicit_preferred_tier:${input.preferredEngineTier}`,
    };
  }

  if (
    input.hasHandwriting ||
    (input.confidenceScore !== undefined && input.confidenceScore < 0.72)
  ) {
    const profile = ENGINE_PROFILES.MINICPM_V;
    return {
      engineTier: "MINICPM_V",
      estimatedMsPerPage: profile.estimatedMsPerPage,
      expectedConfidence:
        input.confidenceScore !== undefined
          ? Math.max(input.confidenceScore, 0.92)
          : profile.expectedConfidence,
      routingReason: input.hasHandwriting
        ? "vlm_escalation_handwriting"
        : "vlm_escalation_low_confidence",
    };
  }

  if (
    input.hasComplexTables ||
    hasMultiScriptHint(input.languageHints) ||
    (input.confidenceScore !== undefined && input.confidenceScore < 0.85)
  ) {
    const profile = ENGINE_PROFILES.PADDLE_OCR;
    return {
      engineTier: "PADDLE_OCR",
      estimatedMsPerPage: profile.estimatedMsPerPage,
      expectedConfidence:
        input.confidenceScore !== undefined
          ? Math.max(input.confidenceScore, 0.93)
          : profile.expectedConfidence,
      routingReason: input.hasComplexTables
        ? "neural_layout_complex_tables"
        : hasMultiScriptHint(input.languageHints)
          ? "neural_layout_multi_script"
          : "neural_layout_medium_confidence",
    };
  }

  if (
    input.isLowScanDpi ||
    input.confidenceScore === undefined ||
    input.confidenceScore < 0.95
  ) {
    const profile = ENGINE_PROFILES.SURYA_FAST;
    return {
      engineTier: "SURYA_FAST",
      estimatedMsPerPage: profile.estimatedMsPerPage,
      expectedConfidence:
        input.confidenceScore !== undefined
          ? input.confidenceScore
          : profile.expectedConfidence,
      routingReason: input.isLowScanDpi
        ? "fast_neural_low_scan_dpi"
        : "fast_neural_default",
    };
  }

  const profile = ENGINE_PROFILES.TESSERACT_CPU;
  return {
    engineTier: "TESSERACT_CPU",
    estimatedMsPerPage: profile.estimatedMsPerPage,
    expectedConfidence: input.confidenceScore,
    routingReason: "cpu_fast_path_high_confidence_digital",
  };
}

export interface OcrIngestServiceOptions {
  repository?: OcrIngestRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  onEvent?: (event: OcrIngestCloudEvent) => void;
  now?: () => number;
}

export class OcrIngestService {
  private readonly repository: OcrIngestRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly onEvent?: (event: OcrIngestCloudEvent) => void;
  private readonly now: () => number;

  constructor(options: OcrIngestServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaOcrIngestRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.onEvent = options.onEvent;
    this.now = options.now ?? (() => Date.now());
  }

  private enforceRateLimit(teamId: string): void {
    const check = this.rateLimiter.consume(teamId, 1, this.now());
    if (!check.allowed) {
      throw new OcrIngestServiceError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team "${teamId}". Retry after ${check.retryAfterSec}s.`,
        check.retryAfterSec,
      );
    }
  }

  private emitEvent(
    action: OcrIngestEventData["action"],
    job: OcrExtractionJobRecord,
    actorUserId: string,
  ): OcrIngestCloudEvent {
    const event = createCloudEvent<OcrIngestEventData>({
      type: OCR_INGEST_EVENT_TYPE,
      source: OCR_INGEST_EVENT_SOURCE,
      subject: `team/${job.teamId}/ocr-job/${job.id}`,
      data: {
        featureId: OCR_INGEST_FEATURE_ID,
        action,
        jobId: job.id,
        teamId: job.teamId,
        documentId: job.documentId,
        engineTier: job.engineTier,
        status: job.status,
        version: job.version,
        confidenceScore: job.confidenceScore,
        msPerPage: job.msPerPage,
        auditChecksum: job.auditChecksum,
        actorUserId,
      },
    });
    this.onEvent?.(event);
    return event;
  }

  recordUpstreamFailure(teamId: string): boolean {
    return this.circuitBreaker.recordFailure(teamId, this.now());
  }

  isCircuitOpen(teamId: string): boolean {
    return this.circuitBreaker.isOpen(teamId, this.now());
  }

  async listJobs(
    rawFilter: ListOcrJobsFilter,
  ): Promise<OcrExtractionJobRecord[]> {
    const filter = listOcrJobsQuerySchema.parse(rawFilter);
    this.enforceRateLimit(filter.teamId);
    return this.repository.listByTeam(filter);
  }

  async getJobById(
    teamId: string,
    id: string,
  ): Promise<OcrExtractionJobRecord> {
    if (!teamId.trim() || !id.trim()) {
      throw new OcrIngestServiceError(
        400,
        "INVALID_IDENTIFIER",
        "Both teamId and id are required.",
      );
    }
    this.enforceRateLimit(teamId);
    const job = await this.repository.findById(teamId, id);
    if (!job || job.teamId !== teamId) {
      throw new OcrIngestServiceError(
        404,
        "OCR_JOB_NOT_FOUND",
        `OCR extraction job "${id}" was not found for team "${teamId}".`,
      );
    }
    return job;
  }

  async createJob(
    rawInput: CreateOcrJobInput,
    actorUserId: string,
  ): Promise<CreateOcrJobResult> {
    const input = createOcrJobSchema.parse(rawInput);
    this.enforceRateLimit(input.teamId);

    const existing = await this.repository.findByIdempotencyKey(
      input.teamId,
      input.idempotencyKey,
    );
    if (existing) {
      if (existing.teamId !== input.teamId) {
        throw new OcrIngestServiceError(
          403,
          "TENANT_ISOLATION_VIOLATION",
          "Cross-tenant idempotency conflict detected.",
        );
      }
      const event = this.emitEvent(
        existing.status === "DEGRADED" ? "DEGRADED" : "CREATED",
        existing,
        actorUserId,
      );
      return {
        job: existing,
        idempotentReplay: true,
        degraded: existing.status === "DEGRADED",
        event,
      };
    }

    const circuitOpen = this.circuitBreaker.isOpen(input.teamId, this.now());
    const routing = circuitOpen
      ? {
          engineTier: "TESSERACT_CPU" as OcrEngineTier,
          estimatedMsPerPage: ENGINE_PROFILES.TESSERACT_CPU.estimatedMsPerPage,
          expectedConfidence: Math.min(input.confidenceScore ?? 0.78, 0.82),
          routingReason: "circuit_breaker_open_cpu_degraded_fallback",
        }
      : selectOcrEngine({
          confidenceScore: input.confidenceScore,
          preferredEngineTier: input.preferredEngineTier,
          languageHints: input.languageHints,
          hasHandwriting: input.hasHandwriting,
          hasComplexTables: input.hasComplexTables,
          isLowScanDpi: input.isLowScanDpi,
        });

    const status: OcrJobStatus = circuitOpen ? "DEGRADED" : "COMPLETED";
    const version = 1;
    const auditChecksum = computeOcrAuditChecksum(
      {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        engineTier: routing.engineTier,
        pageCount: input.pageCount,
        confidenceScore: routing.expectedConfidence,
        msPerPage: routing.estimatedMsPerPage,
        status,
        version,
        createdByUserId: actorUserId,
      },
      this.signingSecret,
    );

    const payloadJson: OcrExtractionPayload = {
      sourceType: input.sourceType,
      filename: input.filename,
      mimeType: input.mimeType,
      fileSizeBytes: input.fileSizeBytes,
      languageHints: input.languageHints,
      hasHandwriting: input.hasHandwriting,
      hasComplexTables: input.hasComplexTables,
      isLowScanDpi: input.isLowScanDpi,
      routingReason: routing.routingReason,
      extractedTextPreview: input.extractedTextPreview,
      extractedBlocksCount: input.extractedBlocksCount,
      degradedFallback: circuitOpen || undefined,
    };

    try {
      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        engineTier: routing.engineTier,
        pageCount: input.pageCount,
        confidenceScore: routing.expectedConfidence,
        msPerPage: routing.estimatedMsPerPage,
        status,
        version,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      if (!circuitOpen) {
        this.circuitBreaker.recordSuccess(input.teamId);
      }

      const event = this.emitEvent(
        circuitOpen ? "DEGRADED" : "CREATED",
        created,
        actorUserId,
      );

      return {
        job: created,
        idempotentReplay: false,
        degraded: circuitOpen,
        event,
      };
    } catch (error) {
      this.circuitBreaker.recordFailure(input.teamId, this.now());
      throw error;
    }
  }

  async updateJob(
    rawInput: UpdateOcrJobInput,
    actorUserId: string,
  ): Promise<UpdateOcrJobResult> {
    const input = updateOcrJobSchema.parse(rawInput);
    this.enforceRateLimit(input.teamId);

    const existing = await this.repository.findById(input.teamId, input.id);
    if (!existing || existing.teamId !== input.teamId) {
      throw new OcrIngestServiceError(
        404,
        "OCR_JOB_NOT_FOUND",
        `OCR extraction job "${input.id}" was not found for team "${input.teamId}".`,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new OcrIngestServiceError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
      );
    }

    const nextVersion = existing.version + 1;
    const nextStatus = input.status ?? existing.status;
    const nextEngineTier = input.engineTier ?? existing.engineTier;
    const nextConfidence = input.confidenceScore ?? existing.confidenceScore;
    const nextMsPerPage = input.msPerPage ?? existing.msPerPage;
    const nextPayload: OcrExtractionPayload = {
      ...existing.payloadJson,
      ...(input.failureReason !== undefined
        ? { failureReason: input.failureReason }
        : {}),
      ...(input.extractedTextPreview !== undefined
        ? { extractedTextPreview: input.extractedTextPreview }
        : {}),
      ...(input.extractedBlocksCount !== undefined
        ? { extractedBlocksCount: input.extractedBlocksCount }
        : {}),
      degradedFallback:
        nextStatus === "DEGRADED"
          ? true
          : existing.payloadJson.degradedFallback,
    };

    const nextChecksum = computeOcrAuditChecksum(
      {
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        documentId: existing.documentId,
        engineTier: nextEngineTier,
        pageCount: existing.pageCount,
        confidenceScore: nextConfidence,
        msPerPage: nextMsPerPage,
        status: nextStatus,
        version: nextVersion,
        createdByUserId: existing.createdByUserId,
      },
      this.signingSecret,
    );

    const updated = await this.repository.updateWithOptimisticLock({
      teamId: input.teamId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      nextVersion,
      status: nextStatus,
      engineTier: nextEngineTier,
      confidenceScore: nextConfidence,
      msPerPage: nextMsPerPage,
      auditChecksum: nextChecksum,
      payloadJson: nextPayload,
    });

    if (!updated) {
      throw new OcrIngestServiceError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict while updating job "${input.id}" at version ${input.expectedVersion}.`,
      );
    }

    if (nextStatus === "FAILED") {
      this.circuitBreaker.recordFailure(input.teamId, this.now());
    } else if (nextStatus === "COMPLETED") {
      this.circuitBreaker.recordSuccess(input.teamId);
    }

    const event = this.emitEvent(
      nextStatus === "DEGRADED" ? "DEGRADED" : "UPDATED",
      updated,
      actorUserId,
    );

    return { job: updated, event };
  }

  async deleteJob(
    rawInput: DeleteOcrJobInput,
    actorUserId: string,
  ): Promise<DeleteOcrJobResult> {
    const input = deleteOcrJobSchema.parse(rawInput);
    this.enforceRateLimit(input.teamId);

    const existing = await this.repository.findById(input.teamId, input.id);
    if (!existing || existing.teamId !== input.teamId) {
      throw new OcrIngestServiceError(
        404,
        "OCR_JOB_NOT_FOUND",
        `OCR extraction job "${input.id}" was not found for team "${input.teamId}".`,
      );
    }

    const deleted = await this.repository.deleteById(input.teamId, input.id);
    if (!deleted) {
      throw new OcrIngestServiceError(
        404,
        "OCR_JOB_NOT_FOUND",
        `OCR extraction job "${input.id}" could not be deleted.`,
      );
    }

    const event = this.emitEvent("DELETED", existing, actorUserId);

    return {
      deleted: true,
      id: existing.id,
      teamId: existing.teamId,
      event,
    };
  }
}

let defaultServiceSingleton: OcrIngestService | undefined;

export function getDefaultOcrIngestService(): OcrIngestService {
  if (!defaultServiceSingleton) {
    defaultServiceSingleton = new OcrIngestService();
  }
  return defaultServiceSingleton;
}
