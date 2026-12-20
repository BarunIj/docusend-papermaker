import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { computeBuyerIntentAuditChecksum } from "./crypto";
import {
  type BuyerIntentDetectorRepository,
  PrismaBuyerIntentDetectorRepository,
} from "./repository";
import {
  BUYER_INTENT_EVENT_SOURCE,
  BUYER_INTENT_EVENT_TYPE,
  type BuyerIntentEvaluationResult,
  type BuyerIntentPayload,
  type BuyerIntentSignalDTO,
  type BuyerIntentSignalMutationResult,
  type BuyerIntentSignalRecord,
  type BuyerIntentStatus,
  type CreateBuyerIntentInput,
  type DeleteBuyerIntentInput,
  type ListBuyerIntentQuery,
  type UpdateBuyerIntentInput,
} from "./types";

const BASELINE_WORDS_PER_MINUTE = 225;
const MIN_EXPECTED_READ_MS = 2_000;
const HIGH_CONVICTION_THRESHOLD = 0.65;
const RAPID_PAGE_BURST_THRESHOLD = 4.0;
const MAX_DWELL_RATIO_CAP = 3.0;

const BOT_UA_PATTERNS = [
  /headlesschrome/i,
  /phantomjs/i,
  /puppeteer/i,
  /playwright/i,
  /selenium/i,
  /python-requests/i,
  /curl\//i,
  /wget\//i,
  /googlebot/i,
  /bingbot/i,
  /slackbot/i,
  /linkedinbot/i,
  /crawler/i,
  /spider/i,
  /\bbot\b/i,
];

export class BuyerIntentServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "BuyerIntentServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

export function evaluateBuyerIntent(input: {
  rawDwellMs: number;
  pageWordCount: number;
  scrollDepthPct?: number;
  userAgent?: string;
  isHeadless?: boolean;
  webdriverDetected?: boolean;
  pagesPerSecond?: number;
}): BuyerIntentEvaluationResult {
  const safeWordCount = Math.max(1, Math.round(input.pageWordCount));
  const safeRawDwellMs = Math.max(0, Math.round(input.rawDwellMs));
  const scrollDepth = Math.min(100, Math.max(0, input.scrollDepthPct ?? 100));
  const pagesPerSecond = Math.max(0, input.pagesPerSecond ?? 0);

  const expectedReadMs = Math.max(
    MIN_EXPECTED_READ_MS,
    Math.round((safeWordCount / BASELINE_WORDS_PER_MINUTE) * 60_000),
  );

  const botReasonCodes: string[] = [];
  if (input.isHeadless) {
    botReasonCodes.push("HEADLESS_BROWSER");
  }
  if (input.webdriverDetected) {
    botReasonCodes.push("WEBDRIVER_DETECTED");
  }
  if (
    input.userAgent &&
    BOT_UA_PATTERNS.some((pattern) => pattern.test(input.userAgent!))
  ) {
    botReasonCodes.push("BOT_USER_AGENT");
  }
  if (pagesPerSecond >= RAPID_PAGE_BURST_THRESHOLD) {
    botReasonCodes.push("RAPID_PAGE_BURST");
  }

  const botFiltered = botReasonCodes.length > 0;
  if (botFiltered) {
    return {
      intentScore: 0,
      normalizedDwellMs: 0,
      expectedReadMs,
      dwellRatio: 0,
      botFiltered: true,
      botReasonCodes,
      status: "BOT_FILTERED",
    };
  }

  const cappedRatio = Math.min(
    MAX_DWELL_RATIO_CAP,
    safeRawDwellMs / expectedReadMs,
  );
  const normalizedDwellMs = Math.round(cappedRatio * expectedReadMs);
  const readingComponent = Math.min(1, cappedRatio);
  const scrollComponent = scrollDepth / 100;
  const intentScore = Number(
    Math.min(1, readingComponent * 0.75 + scrollComponent * 0.25).toFixed(4),
  );
  const status: BuyerIntentStatus =
    intentScore >= HIGH_CONVICTION_THRESHOLD ? "HIGH_CONVICTION" : "SKIMMING";

  return {
    intentScore,
    normalizedDwellMs,
    expectedReadMs,
    dwellRatio: Number(cappedRatio.toFixed(4)),
    botFiltered: false,
    botReasonCodes,
    status,
  };
}

function toDTO(record: BuyerIntentSignalRecord): BuyerIntentSignalDTO {
  return {
    id: record.id,
    teamId: record.teamId,
    idempotencyKey: record.idempotencyKey,
    viewerSessionId: record.viewerSessionId,
    intentScore: record.intentScore,
    normalizedDwellMs: record.normalizedDwellMs,
    botFiltered: record.botFiltered,
    status: record.status,
    version: record.version,
    auditChecksum: record.auditChecksum,
    payloadJson: record.payloadJson,
    createdByUserId: record.createdByUserId,
    createdAt:
      record.createdAt instanceof Date
        ? record.createdAt.toISOString()
        : String(record.createdAt),
    updatedAt:
      record.updatedAt instanceof Date
        ? record.updatedAt.toISOString()
        : String(record.updatedAt),
  };
}

export interface BuyerIntentServiceOptions {
  repository?: BuyerIntentDetectorRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export class BuyerIntentDetectorService {
  private readonly repository: BuyerIntentDetectorRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: BuyerIntentServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaBuyerIntentDetectorRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private assertRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1);
    if (!decision.allowed) {
      throw new BuyerIntentServiceError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}. Retry after ${decision.retryAfterSec}s.`,
        decision.retryAfterSec,
      );
    }
  }

  private assertCircuitClosed(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId)) {
      throw new BuyerIntentServiceError(
        503,
        "CIRCUIT_OPEN",
        `Circuit breaker is open for team ${teamId}. Service temporarily degraded.`,
      );
    }
  }

  private buildSignalEvent(dto: BuyerIntentSignalDTO, action: string) {
    return createCloudEvent({
      type: BUYER_INTENT_EVENT_TYPE,
      source: BUYER_INTENT_EVENT_SOURCE,
      subject: `${dto.teamId}/${dto.id}`,
      data: {
        action,
        signalId: dto.id,
        teamId: dto.teamId,
        viewerSessionId: dto.viewerSessionId,
        intentScore: dto.intentScore,
        normalizedDwellMs: dto.normalizedDwellMs,
        botFiltered: dto.botFiltered,
        status: dto.status,
        version: dto.version,
        auditChecksum: dto.auditChecksum,
      },
    });
  }

  async listSignals(
    query: ListBuyerIntentQuery,
  ): Promise<BuyerIntentSignalDTO[]> {
    this.assertRateLimit(query.teamId);
    this.assertCircuitClosed(query.teamId);

    try {
      const records = await this.repository.listByTeam({
        teamId: query.teamId,
        viewerSessionId: query.viewerSessionId,
        status: query.status,
        limit: query.limit ?? 50,
      });
      this.circuitBreaker.recordSuccess(query.teamId);
      return records.map(toDTO);
    } catch (error) {
      this.circuitBreaker.recordFailure(query.teamId);
      throw error;
    }
  }

  async createSignal(
    input: CreateBuyerIntentInput,
    actorUserId: string,
  ): Promise<BuyerIntentSignalMutationResult> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    const existing = await this.repository
      .findByTeamAndIdempotencyKey(input.teamId, input.idempotencyKey)
      .catch((error) => {
        this.circuitBreaker.recordFailure(input.teamId);
        throw error;
      });

    if (existing) {
      this.circuitBreaker.recordSuccess(input.teamId);
      const dto = toDTO(existing);
      return {
        signal: dto,
        event: this.buildSignalEvent(dto, "deduplicated"),
        deduplicated: true,
        degraded: dto.status === "DEGRADED",
      };
    }

    const evaluation = evaluateBuyerIntent({
      rawDwellMs: input.rawDwellMs,
      pageWordCount: input.pageWordCount,
      scrollDepthPct: input.scrollDepthPct,
      userAgent: input.userAgent,
      isHeadless: input.isHeadless,
      webdriverDetected: input.webdriverDetected,
      pagesPerSecond: input.pagesPerSecond,
    });

    const payloadJson: BuyerIntentPayload = {
      rawDwellMs: Math.max(0, Math.round(input.rawDwellMs)),
      pageWordCount: Math.max(1, Math.round(input.pageWordCount)),
      expectedReadMs: evaluation.expectedReadMs,
      normalizedDwellMs: evaluation.normalizedDwellMs,
      dwellRatio: evaluation.dwellRatio,
      dropOffPage: input.dropOffPage ?? null,
      totalPages: input.totalPages ?? 1,
      scrollDepthPct: Math.min(100, Math.max(0, input.scrollDepthPct ?? 100)),
      isHeadless: Boolean(input.isHeadless || input.webdriverDetected),
      botUserAgentDetected:
        evaluation.botReasonCodes.includes("BOT_USER_AGENT"),
      rapidPageBurst: evaluation.botReasonCodes.includes("RAPID_PAGE_BURST"),
      botReasonCodes: evaluation.botReasonCodes,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    };

    const auditChecksum = computeBuyerIntentAuditChecksum(
      {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        viewerSessionId: input.viewerSessionId,
        intentScore: evaluation.intentScore,
        normalizedDwellMs: evaluation.normalizedDwellMs,
        botFiltered: evaluation.botFiltered,
        status: evaluation.status,
        version: 1,
        createdByUserId: actorUserId,
        payloadJson,
      },
      this.signingSecret,
    );

    try {
      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        viewerSessionId: input.viewerSessionId,
        intentScore: evaluation.intentScore,
        normalizedDwellMs: evaluation.normalizedDwellMs,
        botFiltered: evaluation.botFiltered,
        status: evaluation.status,
        version: 1,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });
      this.circuitBreaker.recordSuccess(input.teamId);
      const dto = toDTO(created);
      return {
        signal: dto,
        event: this.buildSignalEvent(dto, "created"),
        deduplicated: false,
        degraded: dto.status === "DEGRADED",
      };
    } catch (error) {
      this.circuitBreaker.recordFailure(input.teamId);
      throw error;
    }
  }

  async updateSignalStatus(
    input: UpdateBuyerIntentInput,
  ): Promise<BuyerIntentSignalMutationResult> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    const existing = await this.repository
      .findByIdForTeam(input.teamId, input.id)
      .catch((error) => {
        this.circuitBreaker.recordFailure(input.teamId);
        throw error;
      });

    if (!existing) {
      throw new BuyerIntentServiceError(
        404,
        "NOT_FOUND",
        `Buyer intent signal ${input.id} not found for team ${input.teamId}.`,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new BuyerIntentServiceError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict: expected version ${input.expectedVersion}, current version ${existing.version}.`,
      );
    }

    const nextPayload: BuyerIntentPayload = {
      ...existing.payloadJson,
      ...(input.metadata
        ? {
            metadata: {
              ...(existing.payloadJson.metadata ?? {}),
              ...input.metadata,
            },
          }
        : {}),
    };

    const nextVersion = existing.version + 1;
    const auditChecksum = computeBuyerIntentAuditChecksum(
      {
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        viewerSessionId: existing.viewerSessionId,
        intentScore: existing.intentScore,
        normalizedDwellMs: existing.normalizedDwellMs,
        botFiltered: existing.botFiltered,
        status: input.status,
        version: nextVersion,
        createdByUserId: existing.createdByUserId,
        payloadJson: nextPayload,
      },
      this.signingSecret,
    );

    let updated: BuyerIntentSignalRecord | null;
    try {
      updated = await this.repository.updateWithOptimisticLock({
        teamId: input.teamId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        status: input.status,
        auditChecksum,
        payloadJson: nextPayload,
      });
      this.circuitBreaker.recordSuccess(input.teamId);
    } catch (error) {
      this.circuitBreaker.recordFailure(input.teamId);
      throw error;
    }

    if (!updated) {
      throw new BuyerIntentServiceError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict while updating signal ${input.id}.`,
      );
    }

    const dto = toDTO(updated);
    return {
      signal: dto,
      event: this.buildSignalEvent(dto, "updated"),
      deduplicated: false,
      degraded: dto.status === "DEGRADED",
    };
  }

  async deleteSignal(
    input: DeleteBuyerIntentInput,
  ): Promise<{ deleted: true }> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    let deleted: boolean;
    try {
      deleted = await this.repository.deleteForTeam(input.teamId, input.id);
      this.circuitBreaker.recordSuccess(input.teamId);
    } catch (error) {
      this.circuitBreaker.recordFailure(input.teamId);
      throw error;
    }

    if (!deleted) {
      throw new BuyerIntentServiceError(
        404,
        "NOT_FOUND",
        `Buyer intent signal ${input.id} not found for team ${input.teamId}.`,
      );
    }

    return { deleted: true };
  }
}

export const buyerIntentDetectorService = new BuyerIntentDetectorService();
