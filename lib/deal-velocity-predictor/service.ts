import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import { computePredictionAuditChecksum } from "./crypto";
import {
  PrismaDealVelocityPredictorRepository,
  type DealVelocityPredictorRepository,
} from "./repository";
import {
  DEAL_VELOCITY_EVENT_SOURCE,
  DEAL_VELOCITY_EVENT_TYPE,
  DEAL_VELOCITY_FEATURE_ID,
  DealVelocityPredictorError,
  type CreateDealVelocityPredictionInput,
  type DealVelocityPayload,
  type DealVelocityPredictionRecord,
  type DealVelocitySignals,
  type DealVelocityStatus,
  type PredictionComputationResult,
  type PredictionMutationResult,
  type UpdateDealVelocityPredictionInput,
} from "./types";

const BAYESIAN_SAMPLE_THRESHOLD = 10;
const PRIOR_WIN_RATE = 0.38;
const PRIOR_MEDIAN_DAYS_TO_CLOSE = 45;
const PRIOR_PSEUDO_COUNT = 10;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Pure non-PII Bayesian prior calibration + multi-stakeholder depth survival scoring.
 * Uses an uninformative/domain Beta-Binomial shrinkage prior whenever historicalSampleSize < 10.
 */
export function computeDealVelocityPrediction(
  signals: DealVelocitySignals,
): PredictionComputationResult {
  const n = Math.max(0, signals.historicalSampleSize);
  const bayesianPriorUsed = n < BAYESIAN_SAMPLE_THRESHOLD;

  const observedWinRate =
    signals.historicalWinRate !== undefined
      ? clamp(signals.historicalWinRate, 0, 1)
      : PRIOR_WIN_RATE;

  const observedMedianDays =
    signals.historicalMedianDaysToClose !== undefined
      ? clamp(signals.historicalMedianDaysToClose, 1, 365)
      : PRIOR_MEDIAN_DAYS_TO_CLOSE;

  // Beta-Binomial posterior mean with pseudo-count weight when sample size < 10
  const priorWeight = bayesianPriorUsed
    ? roundTwo(PRIOR_PSEUDO_COUNT / (n + PRIOR_PSEUDO_COUNT))
    : 0;

  const calibratedBaseRate = bayesianPriorUsed
    ? (n * observedWinRate + PRIOR_PSEUDO_COUNT * PRIOR_WIN_RATE) /
      (n + PRIOR_PSEUDO_COUNT)
    : observedWinRate;

  const calibratedBaseDays = bayesianPriorUsed
    ? (n * observedMedianDays +
        PRIOR_PSEUDO_COUNT * PRIOR_MEDIAN_DAYS_TO_CLOSE) /
      (n + PRIOR_PSEUDO_COUNT)
    : observedMedianDays;

  // Multi-stakeholder depth factor (0.25 .. 1.35)
  const depthCurve = Math.min(1, Math.log2(signals.stakeholderCount + 1) / 3);
  const sponsorBonus = signals.executiveSponsorEngaged ? 0.2 : 0;
  const legalBonus = signals.legalReviewStarted ? 0.15 : 0;
  const stakeholderDepthFactor = roundTwo(
    clamp(0.25 + depthCurve * 0.75 + sponsorBonus + legalBonus, 0.25, 1.35),
  );

  // Engagement velocity & friction survival score (0 .. 1)
  const viewSignal = Math.min(1, signals.documentViewsCount / 20);
  const responsivenessSignal = clamp(
    1 - signals.avgResponseHours / 120,
    0.05,
    1,
  );
  const redlineFriction = clamp(signals.redlineRounds * 0.04, 0, 0.32);

  const survivalScore = roundTwo(
    clamp(
      0.35 * (stakeholderDepthFactor / 1.35) +
        0.3 * viewSignal +
        0.35 * responsivenessSignal -
        redlineFriction * 0.4,
      0.05,
      0.99,
    ),
  );

  const closeProbabilityPct = roundTwo(
    clamp((0.45 * calibratedBaseRate + 0.55 * survivalScore) * 100, 1, 99),
  );

  // Estimate days to close inversely proportional to survival & stakeholder depth
  const velocityMultiplier = clamp(
    1.45 - survivalScore * 0.75 + signals.redlineRounds * 0.06,
    0.45,
    2.4,
  );
  const estimatedDaysToClose = Math.max(
    1,
    Math.round(calibratedBaseDays * velocityMultiplier),
  );

  const readinessTier: "HIGH" | "MEDIUM" | "LOW" =
    closeProbabilityPct >= 65
      ? "HIGH"
      : closeProbabilityPct >= 38
        ? "MEDIUM"
        : "LOW";

  return {
    closeProbabilityPct,
    estimatedDaysToClose,
    bayesianPriorUsed,
    survivalScore,
    stakeholderDepthFactor,
    readinessTier,
    effectiveSampleSize: n,
    priorWeight,
  };
}

export interface DealVelocityPredictorServiceOptions {
  repository?: DealVelocityPredictorRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
}

export class DealVelocityPredictorService {
  private readonly repository: DealVelocityPredictorRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => number;

  constructor(options: DealVelocityPredictorServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaDealVelocityPredictorRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.now = options.now ?? (() => Date.now());
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new DealVelocityPredictorError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team ${teamId}. Retry in ${decision.retryAfterSec}s.`,
        decision.retryAfterSec,
      );
    }
  }

  private buildEvent(
    action: "created" | "updated" | "deleted" | "deduplicated" | "degraded",
    record: {
      id: string;
      teamId: string;
      dealId: string;
      closeProbabilityPct: number;
      estimatedDaysToClose: number;
      bayesianPriorUsed: boolean;
      status: string;
      version: number;
    },
  ) {
    return createCloudEvent({
      type: DEAL_VELOCITY_EVENT_TYPE,
      source: DEAL_VELOCITY_EVENT_SOURCE,
      subject: `${record.teamId}/${record.dealId}/${record.id}`,
      data: {
        featureId: DEAL_VELOCITY_FEATURE_ID,
        action,
        predictionId: record.id,
        teamId: record.teamId,
        dealId: record.dealId,
        closeProbabilityPct: record.closeProbabilityPct,
        estimatedDaysToClose: record.estimatedDaysToClose,
        bayesianPriorUsed: record.bayesianPriorUsed,
        status: record.status,
        version: record.version,
      },
    });
  }

  async listPredictions(params: {
    teamId: string;
    dealId?: string;
    status?: DealVelocityStatus;
    limit?: number;
  }): Promise<DealVelocityPredictionRecord[]> {
    this.enforceRateLimit(params.teamId);

    if (this.circuitBreaker.isOpen(params.teamId, this.now())) {
      throw new DealVelocityPredictorError(
        503,
        "CIRCUIT_OPEN",
        "Deal velocity predictor is temporarily degraded for this tenant.",
      );
    }

    try {
      const records = await this.repository.list({
        teamId: params.teamId,
        dealId: params.dealId,
        status: params.status,
        limit: params.limit,
      });
      this.circuitBreaker.recordSuccess(params.teamId);
      return records;
    } catch (error) {
      this.circuitBreaker.recordFailure(params.teamId, this.now());
      throw error;
    }
  }

  async createPrediction(params: {
    teamId: string;
    actorUserId: string;
    input: CreateDealVelocityPredictionInput;
  }): Promise<PredictionMutationResult> {
    const { teamId, actorUserId, input } = params;
    this.enforceRateLimit(teamId);

    const computed = computeDealVelocityPrediction(input.signals);
    const basePayload: DealVelocityPayload = {
      signals: input.signals,
      survivalScore: computed.survivalScore,
      stakeholderDepthFactor: computed.stakeholderDepthFactor,
      readinessTier: computed.readinessTier,
      effectiveSampleSize: computed.effectiveSampleSize,
      priorWeight: computed.priorWeight,
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    };

    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      const degradedPayload: Record<string, unknown> = {
        ...basePayload,
        degradedReason: "CIRCUIT_OPEN",
      };
      const checksum = computePredictionAuditChecksum(
        {
          teamId,
          idempotencyKey: input.idempotencyKey,
          dealId: input.dealId,
          closeProbabilityPct: computed.closeProbabilityPct,
          estimatedDaysToClose: computed.estimatedDaysToClose,
          bayesianPriorUsed: true,
          status: "DEGRADED",
          version: 1,
          payloadJson: degradedPayload,
        },
        this.signingSecret,
      );
      const nowDate = new Date(this.now());
      const degradedRecord: DealVelocityPredictionRecord = {
        id: `degraded-${input.idempotencyKey}`,
        teamId,
        idempotencyKey: input.idempotencyKey,
        dealId: input.dealId,
        closeProbabilityPct: computed.closeProbabilityPct,
        estimatedDaysToClose: computed.estimatedDaysToClose,
        bayesianPriorUsed: true,
        status: "DEGRADED",
        version: 1,
        auditChecksum: checksum,
        payloadJson: degradedPayload,
        createdByUserId: actorUserId,
        createdAt: nowDate,
        updatedAt: nowDate,
      };
      return {
        record: degradedRecord,
        event: this.buildEvent("degraded", degradedRecord),
        deduplicated: false,
        degraded: true,
      };
    }

    try {
      const existing = await this.repository.findByIdempotencyKey(
        teamId,
        input.idempotencyKey,
      );
      if (existing) {
        this.circuitBreaker.recordSuccess(teamId);
        return {
          record: existing,
          event: this.buildEvent("deduplicated", existing),
          deduplicated: true,
          degraded: existing.status === "DEGRADED",
        };
      }

      const payloadJson: Record<string, unknown> = { ...basePayload };
      const auditChecksum = computePredictionAuditChecksum(
        {
          teamId,
          idempotencyKey: input.idempotencyKey,
          dealId: input.dealId,
          closeProbabilityPct: computed.closeProbabilityPct,
          estimatedDaysToClose: computed.estimatedDaysToClose,
          bayesianPriorUsed: computed.bayesianPriorUsed,
          status: "ACTIVE",
          version: 1,
          payloadJson,
        },
        this.signingSecret,
      );

      const created = await this.repository.create({
        teamId,
        idempotencyKey: input.idempotencyKey,
        dealId: input.dealId,
        closeProbabilityPct: computed.closeProbabilityPct,
        estimatedDaysToClose: computed.estimatedDaysToClose,
        bayesianPriorUsed: computed.bayesianPriorUsed,
        status: "ACTIVE",
        version: 1,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });
      this.circuitBreaker.recordSuccess(teamId);
      return {
        record: created,
        event: this.buildEvent("created", created),
        deduplicated: false,
        degraded: false,
      };
    } catch (error) {
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw error;
    }
  }

  async updatePrediction(params: {
    teamId: string;
    input: UpdateDealVelocityPredictionInput;
  }): Promise<PredictionMutationResult> {
    const { teamId, input } = params;
    this.enforceRateLimit(teamId);

    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      throw new DealVelocityPredictorError(
        503,
        "CIRCUIT_OPEN",
        "Deal velocity predictor is temporarily degraded for this tenant.",
      );
    }

    try {
      const existing = await this.repository.findById(teamId, input.id);
      if (!existing) {
        throw new DealVelocityPredictorError(
          404,
          "NOT_FOUND",
          `Prediction ${input.id} not found for team ${teamId}.`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new DealVelocityPredictorError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, actual version ${existing.version}.`,
        );
      }

      let nextCloseProbabilityPct = existing.closeProbabilityPct;
      let nextEstimatedDaysToClose = existing.estimatedDaysToClose;
      let nextBayesianPriorUsed = existing.bayesianPriorUsed;
      let nextPayloadJson: Record<string, unknown> = {
        ...existing.payloadJson,
      };

      if (input.signals) {
        const computed = computeDealVelocityPrediction(input.signals);
        nextCloseProbabilityPct = computed.closeProbabilityPct;
        nextEstimatedDaysToClose = computed.estimatedDaysToClose;
        nextBayesianPriorUsed = computed.bayesianPriorUsed;
        nextPayloadJson = {
          ...nextPayloadJson,
          signals: input.signals,
          survivalScore: computed.survivalScore,
          stakeholderDepthFactor: computed.stakeholderDepthFactor,
          readinessTier: computed.readinessTier,
          effectiveSampleSize: computed.effectiveSampleSize,
          priorWeight: computed.priorWeight,
        };
      }

      if (input.notes !== undefined) {
        nextPayloadJson.notes = input.notes;
      }

      const nextStatus: DealVelocityStatus = input.status ?? existing.status;
      const nextVersion = existing.version + 1;

      const auditChecksum = computePredictionAuditChecksum(
        {
          teamId,
          idempotencyKey: existing.idempotencyKey,
          dealId: existing.dealId,
          closeProbabilityPct: nextCloseProbabilityPct,
          estimatedDaysToClose: nextEstimatedDaysToClose,
          bayesianPriorUsed: nextBayesianPriorUsed,
          status: nextStatus,
          version: nextVersion,
          payloadJson: nextPayloadJson,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateWithOptimisticLock({
        id: input.id,
        teamId,
        expectedVersion: input.expectedVersion,
        closeProbabilityPct: nextCloseProbabilityPct,
        estimatedDaysToClose: nextEstimatedDaysToClose,
        bayesianPriorUsed: nextBayesianPriorUsed,
        status: nextStatus,
        auditChecksum,
        payloadJson: nextPayloadJson,
      });

      if (!updated) {
        throw new DealVelocityPredictorError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict updating prediction ${input.id}.`,
        );
      }

      this.circuitBreaker.recordSuccess(teamId);
      return {
        record: updated,
        event: this.buildEvent("updated", updated),
        deduplicated: false,
        degraded: updated.status === "DEGRADED",
      };
    } catch (error) {
      if (!(error instanceof DealVelocityPredictorError)) {
        this.circuitBreaker.recordFailure(teamId, this.now());
      }
      throw error;
    }
  }

  async deletePrediction(params: {
    teamId: string;
    id: string;
  }): Promise<{ deleted: true; event: ReturnType<typeof createCloudEvent> }> {
    const { teamId, id } = params;
    this.enforceRateLimit(teamId);

    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      throw new DealVelocityPredictorError(
        503,
        "CIRCUIT_OPEN",
        "Deal velocity predictor is temporarily degraded for this tenant.",
      );
    }

    try {
      const existing = await this.repository.findById(teamId, id);
      if (!existing) {
        throw new DealVelocityPredictorError(
          404,
          "NOT_FOUND",
          `Prediction ${id} not found for team ${teamId}.`,
        );
      }

      const deleted = await this.repository.delete(teamId, id);
      if (!deleted) {
        throw new DealVelocityPredictorError(
          404,
          "NOT_FOUND",
          `Prediction ${id} could not be deleted for team ${teamId}.`,
        );
      }

      this.circuitBreaker.recordSuccess(teamId);
      return {
        deleted: true,
        event: this.buildEvent("deleted", existing),
      };
    } catch (error) {
      if (!(error instanceof DealVelocityPredictorError)) {
        this.circuitBreaker.recordFailure(teamId, this.now());
      }
      throw error;
    }
  }
}

export const defaultDealVelocityPredictorService =
  new DealVelocityPredictorService();
