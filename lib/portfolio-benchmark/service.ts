import {
  computeCohortDigestHex,
  computeUsageEventHash,
  EnvConfigError,
  generateIdempotencyKey,
  resolveSigningSecret,
  SIGNING_SECRET_ENV_KEYS,
} from "./crypto";
import type { PortfolioBenchmarkRepository } from "./repository";
import {
  K_ANONYMITY_MIN,
  PortfolioBenchmarkError,
  type BenchmarkMetrics,
  type ClosedDealBaseline,
  type CompareRoomInput,
  type CreateCohortInput,
  type FundingStage,
  type ListCohortsFilter,
  type PortfolioBenchmarkCohortRecord,
  type PortfolioBenchmarkListResult,
  type PortfolioBenchmarkUsageEventRecord,
  type RoomBenchmarkComparison,
  type UpdateCohortInput,
  type UsageEventType,
} from "./types";

/**
 * R38 closed-deal reference baselines stratified by funding stage.
 * Used to compute deterministic dwell-delta and slide-delta comparisons
 * without leaking any individual room telemetry.
 */
export const R38_CLOSED_DEAL_BASELINES: Record<
  FundingStage,
  ClosedDealBaseline
> = {
  SEED: {
    fundingStage: "SEED",
    medianSlideCount: 14,
    medianDwellSeconds: 195,
    p75DwellSeconds: 280,
    closeRatePct: 18.5,
  },
  SERIES_A: {
    fundingStage: "SERIES_A",
    medianSlideCount: 18,
    medianDwellSeconds: 260,
    p75DwellSeconds: 375,
    closeRatePct: 24.0,
  },
  SERIES_B: {
    fundingStage: "SERIES_B",
    medianSlideCount: 22,
    medianDwellSeconds: 340,
    p75DwellSeconds: 490,
    closeRatePct: 29.5,
  },
  GROWTH: {
    fundingStage: "GROWTH",
    medianSlideCount: 28,
    medianDwellSeconds: 420,
    p75DwellSeconds: 610,
    closeRatePct: 33.0,
  },
  MA: {
    fundingStage: "MA",
    medianSlideCount: 36,
    medianDwellSeconds: 580,
    p75DwellSeconds: 840,
    closeRatePct: 41.0,
  },
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function normalizeSector(sector: string): string {
  return sector.trim().toUpperCase().replaceAll(/\s+/g, "_");
}

export function computeBenchmarkMetrics(input: {
  fundingStage: FundingStage;
  sector: string;
  sampleSizeK: number;
  medianSlideCount: number;
  medianDwellSeconds: number;
  p75DwellSeconds: number;
  closeRatePct: number;
  now?: Date;
}): BenchmarkMetrics {
  const baseline = R38_CLOSED_DEAL_BASELINES[input.fundingStage];
  const normalizedSector = normalizeSector(input.sector);
  const spread = Math.max(15, input.p75DwellSeconds - input.medianDwellSeconds);

  const p25 = Math.max(1, Math.round(input.medianDwellSeconds - spread * 0.85));
  const p90 = Math.round(input.p75DwellSeconds + spread * 0.9);
  const dwellDeltaSeconds =
    input.medianDwellSeconds - baseline.medianDwellSeconds;
  const dwellDeltaPct =
    baseline.medianDwellSeconds > 0
      ? round2((dwellDeltaSeconds / baseline.medianDwellSeconds) * 100)
      : 0;

  return {
    baselineRef: "R38",
    fundingStage: input.fundingStage,
    sector: normalizedSector,
    stratificationKey: `${input.fundingStage}::${normalizedSector}`,
    sampleBiasGuard:
      input.sampleSizeK >= K_ANONYMITY_MIN ? "STRATIFIED_OK" : "UNDER_SAMPLED",
    closedDealBaseline: baseline,
    dwellDeltaVsClosedSeconds: dwellDeltaSeconds,
    dwellDeltaPct,
    slideCountDeltaVsClosed: input.medianSlideCount - baseline.medianSlideCount,
    closeRateDeltaPts: round2(input.closeRatePct - baseline.closeRatePct),
    p75ToMedianRatio:
      input.medianDwellSeconds > 0
        ? round2(input.p75DwellSeconds / input.medianDwellSeconds)
        : 1,
    estimatedPercentileBand: {
      p25DwellSeconds: p25,
      p50DwellSeconds: input.medianDwellSeconds,
      p75DwellSeconds: input.p75DwellSeconds,
      p90DwellSeconds: p90,
    },
    computedAt: (input.now ?? new Date()).toISOString(),
  };
}

interface TenantCircuitState {
  failures: number[];
  openedAt: number | null;
}

interface TenantBucketState {
  tokens: number;
  lastRefillMs: number;
}

export interface PortfolioBenchmarkServiceOptions {
  repository: PortfolioBenchmarkRepository;
  secretProvider?: () => string;
  rateLimitCapacity?: number;
  rateLimitRefillPerSecond?: number;
  circuitBreakerFailureThreshold?: number;
  circuitBreakerWindowMs?: number;
  circuitBreakerCooldownMs?: number;
  nowMs?: () => number;
}

export class PortfolioBenchmarkService {
  private readonly repo: PortfolioBenchmarkRepository;
  private readonly secretProvider: () => string;
  private readonly rateLimitCapacity: number;
  private readonly rateLimitRefillPerSecond: number;
  private readonly cbThreshold: number;
  private readonly cbWindowMs: number;
  private readonly cbCooldownMs: number;
  private readonly nowMs: () => number;

  private readonly rateBuckets = new Map<string, TenantBucketState>();
  private readonly circuits = new Map<string, TenantCircuitState>();
  private readonly degradedTenants = new Set<string>();

  constructor(options: PortfolioBenchmarkServiceOptions) {
    this.repo = options.repository;
    this.secretProvider =
      options.secretProvider ??
      (() => resolveSigningSecret(SIGNING_SECRET_ENV_KEYS));
    this.rateLimitCapacity = options.rateLimitCapacity ?? 30;
    this.rateLimitRefillPerSecond = options.rateLimitRefillPerSecond ?? 5;
    this.cbThreshold = options.circuitBreakerFailureThreshold ?? 5;
    this.cbWindowMs = options.circuitBreakerWindowMs ?? 30_000;
    this.cbCooldownMs = options.circuitBreakerCooldownMs ?? 30_000;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  public isTenantDegraded(teamId: string): boolean {
    return this.degradedTenants.has(teamId);
  }

  public setTenantDegraded(teamId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(teamId);
    } else {
      this.degradedTenants.delete(teamId);
    }
  }

  private assertRateLimit(teamId: string): void {
    const now = this.nowMs();
    const bucket = this.rateBuckets.get(teamId) ?? {
      tokens: this.rateLimitCapacity,
      lastRefillMs: now,
    };
    const elapsedSec = Math.max(0, (now - bucket.lastRefillMs) / 1000);
    bucket.tokens = Math.min(
      this.rateLimitCapacity,
      bucket.tokens + elapsedSec * this.rateLimitRefillPerSecond,
    );
    bucket.lastRefillMs = now;

    if (bucket.tokens < 1) {
      this.rateBuckets.set(teamId, bucket);
      throw new PortfolioBenchmarkError(
        429,
        "RATE_LIMIT_EXCEEDED",
        "Rate limit exceeded for this tenant. Retry shortly.",
      );
    }

    bucket.tokens -= 1;
    this.rateBuckets.set(teamId, bucket);
  }

  private assertCircuitClosed(teamId: string): void {
    const state = this.circuits.get(teamId);
    if (!state || state.openedAt === null) {
      return;
    }
    const now = this.nowMs();
    if (now - state.openedAt >= this.cbCooldownMs) {
      // Half-open recovery probe
      state.openedAt = null;
      state.failures = [];
      this.degradedTenants.delete(teamId);
      return;
    }
    throw new PortfolioBenchmarkError(
      503,
      "CIRCUIT_BREAKER_OPEN",
      "Portfolio benchmark service is temporarily unavailable for this tenant.",
    );
  }

  private recordSuccess(teamId: string): void {
    const state = this.circuits.get(teamId);
    if (state) {
      state.failures = [];
      state.openedAt = null;
    }
  }

  private recordFailure(teamId: string): void {
    const now = this.nowMs();
    const state = this.circuits.get(teamId) ?? { failures: [], openedAt: null };
    state.failures = state.failures.filter((ts) => now - ts <= this.cbWindowMs);
    state.failures.push(now);
    if (state.failures.length >= this.cbThreshold) {
      state.openedAt = now;
      this.degradedTenants.add(teamId);
    }
    this.circuits.set(teamId, state);
  }

  private async runGuarded<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.assertCircuitClosed(teamId);
    this.assertRateLimit(teamId);
    try {
      const result = await fn();
      this.recordSuccess(teamId);
      return result;
    } catch (error) {
      // Do not trip the circuit breaker for expected client validation errors (4xx)
      // or explicit missing environment configuration errors.
      if (
        error instanceof PortfolioBenchmarkError &&
        error.httpStatus >= 400 &&
        error.httpStatus < 500
      ) {
        throw error;
      }
      if (error instanceof EnvConfigError) {
        throw error;
      }
      this.recordFailure(teamId);
      throw error;
    }
  }

  private assertKAnonymity(
    sampleSizeK: number,
    kAnonymityMin: number = K_ANONYMITY_MIN,
  ): void {
    const effectiveMin = Math.max(K_ANONYMITY_MIN, kAnonymityMin);
    if (sampleSizeK < effectiveMin) {
      throw new PortfolioBenchmarkError(
        422,
        "K_ANONYMITY_VIOLATION",
        `Cohort suppressed: sampleSizeK (${sampleSizeK}) must be at least ${effectiveMin} to prevent room re-identification.`,
        { sampleSizeK, kAnonymityMin: effectiveMin },
      );
    }
  }

  private async appendUsageEvent(params: {
    teamId: string;
    cohortId: string | null;
    actorId: string;
    eventType: UsageEventType;
    units?: number;
    idempotencyKey?: string;
    metadataJson?: Record<string, unknown>;
  }): Promise<PortfolioBenchmarkUsageEventRecord> {
    const secret = this.secretProvider();
    const idempotencyKey = params.idempotencyKey ?? generateIdempotencyKey();
    const units = params.units ?? 1;
    const metadataJson = params.metadataJson ?? {};
    const eventHash = computeUsageEventHash(
      {
        teamId: params.teamId,
        cohortId: params.cohortId,
        actorId: params.actorId,
        eventType: params.eventType,
        units,
        idempotencyKey,
        metadataJson,
      },
      secret,
    );
    return this.repo.recordUsageEvent({
      teamId: params.teamId,
      cohortId: params.cohortId,
      actorId: params.actorId,
      eventType: params.eventType,
      units,
      idempotencyKey,
      eventHash,
      metadataJson,
    });
  }

  public async listCohorts(
    filter: ListCohortsFilter,
    actorId: string,
  ): Promise<PortfolioBenchmarkListResult> {
    return this.runGuarded(filter.teamId, async () => {
      const cohorts = await this.repo.listCohorts({
        ...filter,
        ...(filter.sector ? { sector: normalizeSector(filter.sector) } : {}),
      });
      const usageEvents = await this.repo.listUsageEvents(filter.teamId);

      // Record query telemetry only when a secret is configured or surface EnvConfigError fail-closed.
      await this.appendUsageEvent({
        teamId: filter.teamId,
        cohortId: null,
        actorId,
        eventType: "COHORT_QUERIED",
        metadataJson: {
          fundingStage: filter.fundingStage ?? "ALL",
          sector: filter.sector ? normalizeSector(filter.sector) : "ALL",
          returnedCount: cohorts.length,
        },
      });

      return {
        cohorts,
        usageEvents,
        degraded: this.isTenantDegraded(filter.teamId),
        kAnonymityMin: K_ANONYMITY_MIN,
      };
    });
  }

  public async createCohort(
    teamId: string,
    actorId: string,
    input: CreateCohortInput,
  ): Promise<{
    cohort: PortfolioBenchmarkCohortRecord;
    deduplicated: boolean;
  }> {
    return this.runGuarded(teamId, async () => {
      const kMin = Math.max(
        K_ANONYMITY_MIN,
        input.kAnonymityMin ?? K_ANONYMITY_MIN,
      );
      this.assertKAnonymity(input.sampleSizeK, kMin);

      // Fail closed if signing secret is missing before writing cohort state.
      this.secretProvider();

      if (input.p75DwellSeconds < input.medianDwellSeconds) {
        throw new PortfolioBenchmarkError(
          400,
          "INVALID_DWELL_DISTRIBUTION",
          "p75DwellSeconds must be greater than or equal to medianDwellSeconds.",
        );
      }

      if (input.idempotencyKey) {
        const existing = await this.repo.findCohortByIdempotencyKey(
          teamId,
          input.idempotencyKey,
        );
        if (existing) {
          return { cohort: existing, deduplicated: true };
        }
      }

      const normalizedSector = normalizeSector(input.sector);
      const metrics = computeBenchmarkMetrics({
        fundingStage: input.fundingStage,
        sector: normalizedSector,
        sampleSizeK: input.sampleSizeK,
        medianSlideCount: input.medianSlideCount,
        medianDwellSeconds: input.medianDwellSeconds,
        p75DwellSeconds: input.p75DwellSeconds,
        closeRatePct: input.closeRatePct,
      });

      const cohortDigestHex = computeCohortDigestHex({
        teamId,
        cohortName: input.cohortName.trim(),
        fundingStage: input.fundingStage,
        sector: normalizedSector,
        sampleSizeK: input.sampleSizeK,
        kAnonymityMin: kMin,
        medianSlideCount: input.medianSlideCount,
        medianDwellSeconds: input.medianDwellSeconds,
        p75DwellSeconds: input.p75DwellSeconds,
        closeRatePct: input.closeRatePct,
      });

      const cohort = await this.repo.createCohort({
        teamId,
        cohortName: input.cohortName.trim(),
        fundingStage: input.fundingStage,
        sector: normalizedSector,
        sampleSizeK: input.sampleSizeK,
        kAnonymityMin: kMin,
        status: "PUBLISHED",
        medianSlideCount: input.medianSlideCount,
        medianDwellSeconds: input.medianDwellSeconds,
        p75DwellSeconds: input.p75DwellSeconds,
        closeRatePct: input.closeRatePct,
        benchmarkMetricsJson: metrics as unknown as Record<string, unknown>,
        cohortDigestHex,
        idempotencyKey: input.idempotencyKey ?? null,
      });

      await this.appendUsageEvent({
        teamId,
        cohortId: cohort.id,
        actorId,
        eventType: "COHORT_PUBLISHED",
        idempotencyKey: input.idempotencyKey
          ? `evt:${input.idempotencyKey}`
          : undefined,
        metadataJson: {
          fundingStage: cohort.fundingStage,
          sector: cohort.sector,
          sampleSizeK: cohort.sampleSizeK,
          cohortDigestHex,
        },
      });

      return { cohort, deduplicated: false };
    });
  }

  public async updateCohort(
    teamId: string,
    actorId: string,
    input: UpdateCohortInput,
  ): Promise<PortfolioBenchmarkCohortRecord> {
    return this.runGuarded(teamId, async () => {
      // Fail closed if signing secret is missing.
      this.secretProvider();

      const existing = await this.repo.findCohortById(teamId, input.id);
      if (!existing) {
        throw new PortfolioBenchmarkError(
          404,
          "COHORT_NOT_FOUND",
          "Benchmark cohort not found for this team.",
        );
      }
      if (existing.version !== input.expectedVersion) {
        throw new PortfolioBenchmarkError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Version mismatch: expected ${input.expectedVersion}, current is ${existing.version}.`,
          {
            expectedVersion: input.expectedVersion,
            currentVersion: existing.version,
          },
        );
      }

      const nextSampleSizeK = input.sampleSizeK ?? existing.sampleSizeK;
      this.assertKAnonymity(nextSampleSizeK, existing.kAnonymityMin);

      const nextMedianDwell =
        input.medianDwellSeconds ?? existing.medianDwellSeconds;
      const nextP75Dwell = input.p75DwellSeconds ?? existing.p75DwellSeconds;
      if (nextP75Dwell < nextMedianDwell) {
        throw new PortfolioBenchmarkError(
          400,
          "INVALID_DWELL_DISTRIBUTION",
          "p75DwellSeconds must be greater than or equal to medianDwellSeconds.",
        );
      }

      const nextStage = input.fundingStage ?? existing.fundingStage;
      const nextSector = normalizeSector(input.sector ?? existing.sector);
      const nextCohortName = (input.cohortName ?? existing.cohortName).trim();
      const nextSlideCount =
        input.medianSlideCount ?? existing.medianSlideCount;
      const nextCloseRatePct = input.closeRatePct ?? existing.closeRatePct;

      const metrics = computeBenchmarkMetrics({
        fundingStage: nextStage,
        sector: nextSector,
        sampleSizeK: nextSampleSizeK,
        medianSlideCount: nextSlideCount,
        medianDwellSeconds: nextMedianDwell,
        p75DwellSeconds: nextP75Dwell,
        closeRatePct: nextCloseRatePct,
      });

      const cohortDigestHex = computeCohortDigestHex({
        teamId,
        cohortName: nextCohortName,
        fundingStage: nextStage,
        sector: nextSector,
        sampleSizeK: nextSampleSizeK,
        kAnonymityMin: existing.kAnonymityMin,
        medianSlideCount: nextSlideCount,
        medianDwellSeconds: nextMedianDwell,
        p75DwellSeconds: nextP75Dwell,
        closeRatePct: nextCloseRatePct,
      });

      const updated = await this.repo.updateCohort(
        teamId,
        input.id,
        input.expectedVersion,
        {
          cohortName: nextCohortName,
          fundingStage: nextStage,
          sector: nextSector,
          sampleSizeK: nextSampleSizeK,
          status: input.status ?? existing.status,
          medianSlideCount: nextSlideCount,
          medianDwellSeconds: nextMedianDwell,
          p75DwellSeconds: nextP75Dwell,
          closeRatePct: nextCloseRatePct,
          benchmarkMetricsJson: metrics as unknown as Record<string, unknown>,
          cohortDigestHex,
        },
      );

      if (!updated) {
        throw new PortfolioBenchmarkError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          "Concurrent update detected. Reload the cohort and retry.",
        );
      }

      await this.appendUsageEvent({
        teamId,
        cohortId: updated.id,
        actorId,
        eventType: "COHORT_UPDATED",
        metadataJson: {
          version: updated.version,
          cohortDigestHex,
          sampleSizeK: updated.sampleSizeK,
        },
      });

      return updated;
    });
  }

  public async compareRoomAgainstCohort(
    teamId: string,
    actorId: string,
    input: CompareRoomInput,
  ): Promise<RoomBenchmarkComparison> {
    return this.runGuarded(teamId, async () => {
      const cohort = await this.repo.findCohortById(teamId, input.cohortId);
      if (!cohort) {
        throw new PortfolioBenchmarkError(
          404,
          "COHORT_NOT_FOUND",
          "Benchmark cohort not found for this team.",
        );
      }
      this.assertKAnonymity(cohort.sampleSizeK, cohort.kAnonymityMin);

      const baseline = R38_CLOSED_DEAL_BASELINES[cohort.fundingStage];
      const dwellDeltaCohort =
        input.roomMedianDwellSeconds - cohort.medianDwellSeconds;
      const dwellDeltaClosed =
        input.roomMedianDwellSeconds - baseline.medianDwellSeconds;
      const slideDeltaCohort = input.roomSlideCount - cohort.medianSlideCount;

      const spread = Math.max(
        15,
        cohort.p75DwellSeconds - cohort.medianDwellSeconds,
      );
      // Deterministic linear interpolation anchored at median = 50th and p75 = 75th percentile
      const rawPercentile = 50 + (dwellDeltaCohort / spread) * 25;
      const estimatedDwellPercentile = Math.round(clamp(rawPercentile, 1, 99));

      const signal: RoomBenchmarkComparison["signal"] =
        estimatedDwellPercentile >= 65
          ? "OUTPERFORMING"
          : estimatedDwellPercentile <= 35
            ? "BELOW_BENCHMARK"
            : "IN_LINE";

      await this.appendUsageEvent({
        teamId,
        cohortId: cohort.id,
        actorId,
        eventType: "COHORT_COMPARED",
        metadataJson: {
          roomSlideCount: input.roomSlideCount,
          roomMedianDwellSeconds: input.roomMedianDwellSeconds,
          estimatedDwellPercentile,
          signal,
        },
      });

      return {
        cohortId: cohort.id,
        cohortName: cohort.cohortName,
        fundingStage: cohort.fundingStage,
        sector: cohort.sector,
        sampleSizeK: cohort.sampleSizeK,
        baselineRef: "R38",
        dwellDeltaVsCohortMedianSeconds: dwellDeltaCohort,
        dwellDeltaVsClosedDealsSeconds: dwellDeltaClosed,
        slideDeltaVsCohortMedian: slideDeltaCohort,
        estimatedDwellPercentile,
        signal,
        cohortDigestHex: cohort.cohortDigestHex,
      };
    });
  }

  public async deleteCohort(
    teamId: string,
    actorId: string,
    cohortId: string,
  ): Promise<{ deleted: boolean; cohortId: string }> {
    return this.runGuarded(teamId, async () => {
      this.secretProvider();

      const deleted = await this.repo.deleteCohortCascade(teamId, cohortId);
      if (!deleted) {
        throw new PortfolioBenchmarkError(
          404,
          "COHORT_NOT_FOUND",
          "Benchmark cohort not found for this team.",
        );
      }

      // Record standalone deletion audit event (cohortId = null so cohort cannot be resurrected)
      await this.appendUsageEvent({
        teamId,
        cohortId: null,
        actorId,
        eventType: "COHORT_DELETED",
        metadataJson: { deletedCohortId: cohortId },
      });

      return { deleted: true, cohortId };
    });
  }
}
