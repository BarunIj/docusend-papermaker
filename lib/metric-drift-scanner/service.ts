import { randomUUID } from "node:crypto";

import {
  type CloudEventEnvelope,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import {
  computeAuditChecksum,
  resolveMetricDriftSigningSecret,
} from "./crypto";
import {
  type MetricDriftScannerRepository,
  PrismaMetricDriftScannerRepository,
} from "./repository";
import {
  type CreateMetricDriftScanInput,
  type DeleteMetricDriftScanInput,
  EVENT_SOURCE,
  EVENT_TYPE,
  FEATURE_ID,
  type ListMetricDriftScansQuery,
  type MetricCurrency,
  type MetricDriftDeleteResult,
  type MetricDriftListResult,
  type MetricDriftPayload,
  type MetricDriftScanEventData,
  type MetricDriftScanRecord,
  type MetricDriftScanResult,
  MetricDriftServiceError,
  type MetricObservationInput,
  type MetricPeriod,
  type NormalizedMetricObservation,
  type UpdateMetricDriftScanInput,
  VARIANCE_THRESHOLD_PCT,
} from "./types";

/**
 * Deterministic static FX reference rates (base USD) for cross-document
 * normalization so scans are reproducible and auditable.
 */
export const CURRENCY_TO_USD_RATES: Record<MetricCurrency, number> = {
  USD: 1.0,
  EUR: 1.08,
  GBP: 1.27,
  INR: 0.012,
  CAD: 0.73,
  AUD: 0.65,
  JPY: 0.0067,
};

/**
 * Deterministic annualization multipliers for period normalization.
 */
export const PERIOD_TO_ANNUAL_MULTIPLIERS: Record<MetricPeriod, number> = {
  ANNUAL: 1,
  QUARTERLY: 4,
  MONTHLY: 12,
};

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function normalizeMetricObservation(
  input: MetricObservationInput,
): NormalizedMetricObservation {
  const currencyRateToUsd = CURRENCY_TO_USD_RATES[input.currency];
  const periodMultiplierToAnnual = PERIOD_TO_ANNUAL_MULTIPLIERS[input.period];
  const normalizedValueUsdAnnual = roundTo(
    input.value * currencyRateToUsd * periodMultiplierToAnnual,
    4,
  );

  return {
    rawValue: input.value,
    rawCurrency: input.currency,
    rawPeriod: input.period,
    normalizedValueUsdAnnual,
    currencyRateToUsd,
    periodMultiplierToAnnual,
    ...(input.asOf !== undefined ? { asOf: input.asOf } : {}),
    ...(input.excerpt !== undefined ? { excerpt: input.excerpt } : {}),
  };
}

export function calculateNormalizedVariance(
  source: NormalizedMetricObservation,
  comparison: NormalizedMetricObservation,
): { variancePct: number; normalizedDeltaUsdAnnual: number } {
  const normalizedDeltaUsdAnnual = roundTo(
    comparison.normalizedValueUsdAnnual - source.normalizedValueUsdAnnual,
    4,
  );

  if (
    source.normalizedValueUsdAnnual === 0 &&
    comparison.normalizedValueUsdAnnual === 0
  ) {
    return { variancePct: 0, normalizedDeltaUsdAnnual: 0 };
  }

  if (source.normalizedValueUsdAnnual === 0) {
    return { variancePct: 100, normalizedDeltaUsdAnnual };
  }

  const variancePct = roundTo(
    (Math.abs(normalizedDeltaUsdAnnual) /
      Math.abs(source.normalizedValueUsdAnnual)) *
      100,
    2,
  );
  return { variancePct, normalizedDeltaUsdAnnual };
}

export function classifyVarianceStatus(
  variancePct: number,
  thresholdPct = VARIANCE_THRESHOLD_PCT,
): "CONTRADICTION" | "CONSISTENT" {
  return variancePct > thresholdPct ? "CONTRADICTION" : "CONSISTENT";
}

function buildCloudEvent(
  scan: MetricDriftScanRecord,
  actorUserId: string,
  action: MetricDriftScanEventData["action"],
  idempotentReplay?: boolean,
): CloudEventEnvelope<MetricDriftScanEventData> {
  return createCloudEvent<MetricDriftScanEventData>({
    type: EVENT_TYPE,
    source: EVENT_SOURCE,
    subject: `${scan.teamId}/scans/${scan.id}`,
    data: {
      featureId: FEATURE_ID,
      teamId: scan.teamId,
      scanId: scan.id,
      metricName: scan.metricName,
      sourceDocId: scan.sourceDocId,
      comparisonDocId: scan.comparisonDocId,
      variancePct: scan.variancePct,
      status: scan.status,
      version: scan.version,
      actorUserId,
      action,
      ...(idempotentReplay ? { idempotentReplay: true } : {}),
    },
  });
}

export interface MetricDriftScannerServiceOptions {
  repository?: MetricDriftScannerRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
}

export class MetricDriftScannerService {
  private readonly repository: MetricDriftScannerRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecretOverride?: string;
  private readonly now: () => number;

  constructor(options: MetricDriftScannerServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaMetricDriftScannerRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecretOverride = options.signingSecret;
    this.now = options.now ?? Date.now;
  }

  private getSigningSecret(): string {
    return this.signingSecretOverride ?? resolveMetricDriftSigningSecret();
  }

  private enforceRateLimit(teamId: string): void {
    const check = this.rateLimiter.consume(teamId, 1, this.now());
    if (!check.allowed) {
      throw new MetricDriftServiceError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}. Retry after ${check.retryAfterSec}s.`,
        check.retryAfterSec,
      );
    }
  }

  private createDegradedScan(
    input: CreateMetricDriftScanInput,
    actorUserId: string,
    payloadJson: MetricDriftPayload,
    variancePct: number,
    reason: string,
  ): MetricDriftScanResult {
    const nowDate = new Date(this.now());
    const degradedPayload: MetricDriftPayload = {
      ...payloadJson,
      degradedReason: reason,
    };
    const secret = this.getSigningSecret();
    const auditChecksum = computeAuditChecksum(
      {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        metricName: input.metricName,
        sourceDocId: input.sourceDocId,
        comparisonDocId: input.comparisonDocId,
        variancePct,
        status: "DEGRADED",
        version: 1,
        payloadJson: degradedPayload,
        createdByUserId: actorUserId,
      },
      secret,
    );
    const degradedScan: MetricDriftScanRecord = {
      id: `degraded_${randomUUID()}`,
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      metricName: input.metricName,
      sourceDocId: input.sourceDocId,
      comparisonDocId: input.comparisonDocId,
      variancePct,
      status: "DEGRADED",
      version: 1,
      auditChecksum,
      payloadJson: degradedPayload,
      createdByUserId: actorUserId,
      createdAt: nowDate,
      updatedAt: nowDate,
    };
    const event = buildCloudEvent(degradedScan, actorUserId, "SCAN_DEGRADED");
    return {
      scan: degradedScan,
      event,
      idempotentReplay: false,
      degraded: true,
    };
  }

  async listScans(
    query: ListMetricDriftScansQuery,
  ): Promise<MetricDriftListResult> {
    this.enforceRateLimit(query.teamId);

    if (this.circuitBreaker.isOpen(query.teamId, this.now())) {
      return { scans: [], degraded: true, count: 0 };
    }

    try {
      const scans = await this.repository.listByTeam(query.teamId, {
        metricName: query.metricName,
        status: query.status,
        limit: query.limit,
      });
      this.circuitBreaker.recordSuccess(query.teamId);
      return { scans, degraded: false, count: scans.length };
    } catch (error) {
      this.circuitBreaker.recordFailure(query.teamId, this.now());
      throw error;
    }
  }

  async createScan(
    input: CreateMetricDriftScanInput,
    actorUserId: string,
  ): Promise<MetricDriftScanResult> {
    this.enforceRateLimit(input.teamId);

    const sourceObservation = normalizeMetricObservation(
      input.sourceObservation,
    );
    const comparisonObservation = normalizeMetricObservation(
      input.comparisonObservation,
    );
    const { variancePct, normalizedDeltaUsdAnnual } =
      calculateNormalizedVariance(sourceObservation, comparisonObservation);
    const status = classifyVarianceStatus(variancePct);

    const payloadJson: MetricDriftPayload = {
      sourceObservation,
      comparisonObservation,
      thresholdPct: VARIANCE_THRESHOLD_PCT,
      normalizedDeltaUsdAnnual,
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    };

    if (this.circuitBreaker.isOpen(input.teamId, this.now())) {
      return this.createDegradedScan(
        input,
        actorUserId,
        payloadJson,
        variancePct,
        "Circuit breaker open after repeated downstream failures.",
      );
    }

    try {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        if (existing.teamId !== input.teamId) {
          throw new MetricDriftServiceError(
            403,
            "CROSS_TENANT_ACCESS",
            "Forbidden: scan does not belong to the requested team.",
          );
        }
        this.circuitBreaker.recordSuccess(input.teamId);
        const event = buildCloudEvent(
          existing,
          actorUserId,
          "SCAN_CREATED",
          true,
        );
        return {
          scan: existing,
          event,
          idempotentReplay: true,
          degraded: existing.status === "DEGRADED",
        };
      }

      const secret = this.getSigningSecret();
      const eventDraft = createCloudEvent<MetricDriftScanEventData>({
        type: EVENT_TYPE,
        source: EVENT_SOURCE,
        subject: `${input.teamId}/scans/pending`,
        data: {
          featureId: FEATURE_ID,
          teamId: input.teamId,
          scanId: "pending",
          metricName: input.metricName,
          sourceDocId: input.sourceDocId,
          comparisonDocId: input.comparisonDocId,
          variancePct,
          status,
          version: 1,
          actorUserId,
          action: "SCAN_CREATED",
        },
      });
      const finalPayload: MetricDriftPayload = {
        ...payloadJson,
        cloudEventId: eventDraft.id,
      };
      const auditChecksum = computeAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          metricName: input.metricName,
          sourceDocId: input.sourceDocId,
          comparisonDocId: input.comparisonDocId,
          variancePct,
          status,
          version: 1,
          payloadJson: finalPayload,
          createdByUserId: actorUserId,
        },
        secret,
      );

      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        metricName: input.metricName,
        sourceDocId: input.sourceDocId,
        comparisonDocId: input.comparisonDocId,
        variancePct,
        status,
        version: 1,
        auditChecksum,
        payloadJson: finalPayload,
        createdByUserId: actorUserId,
      });
      this.circuitBreaker.recordSuccess(input.teamId);

      const event = buildCloudEvent(created, actorUserId, "SCAN_CREATED");
      return {
        scan: created,
        event,
        idempotentReplay: false,
        degraded: false,
      };
    } catch (error) {
      if (error instanceof MetricDriftServiceError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(input.teamId, this.now());
      throw error;
    }
  }

  async updateScanStatus(
    input: UpdateMetricDriftScanInput,
    actorUserId: string,
  ): Promise<MetricDriftScanResult> {
    this.enforceRateLimit(input.teamId);

    if (this.circuitBreaker.isOpen(input.teamId, this.now())) {
      throw new MetricDriftServiceError(
        503,
        "CIRCUIT_OPEN",
        "Service temporarily degraded: circuit breaker is open for this team.",
      );
    }

    try {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing || existing.teamId !== input.teamId) {
        throw new MetricDriftServiceError(
          404,
          "SCAN_NOT_FOUND",
          "Metric drift scan not found for the requested team.",
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new MetricDriftServiceError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, found ${existing.version}.`,
        );
      }

      const nextVersion = existing.version + 1;
      const nextPayload: MetricDriftPayload = {
        ...existing.payloadJson,
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      };
      const secret = this.getSigningSecret();
      const nextChecksum = computeAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          metricName: existing.metricName,
          sourceDocId: existing.sourceDocId,
          comparisonDocId: existing.comparisonDocId,
          variancePct: existing.variancePct,
          status: input.status,
          version: nextVersion,
          payloadJson: nextPayload,
          createdByUserId: existing.createdByUserId,
        },
        secret,
      );

      const updated = await this.repository.updateWithOptimisticLock({
        teamId: input.teamId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        status: input.status,
        auditChecksum: nextChecksum,
        payloadJson: nextPayload,
      });

      if (!updated) {
        throw new MetricDriftServiceError(
          409,
          "VERSION_CONFLICT",
          "Optimistic lock conflict: scan was modified concurrently.",
        );
      }

      this.circuitBreaker.recordSuccess(input.teamId);
      const event = buildCloudEvent(updated, actorUserId, "SCAN_UPDATED");
      return {
        scan: updated,
        event,
        idempotentReplay: false,
        degraded: updated.status === "DEGRADED",
      };
    } catch (error) {
      if (error instanceof MetricDriftServiceError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(input.teamId, this.now());
      throw error;
    }
  }

  async deleteScan(
    input: DeleteMetricDriftScanInput,
    actorUserId: string,
  ): Promise<MetricDriftDeleteResult> {
    this.enforceRateLimit(input.teamId);

    if (this.circuitBreaker.isOpen(input.teamId, this.now())) {
      throw new MetricDriftServiceError(
        503,
        "CIRCUIT_OPEN",
        "Service temporarily degraded: circuit breaker is open for this team.",
      );
    }

    try {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing || existing.teamId !== input.teamId) {
        throw new MetricDriftServiceError(
          404,
          "SCAN_NOT_FOUND",
          "Metric drift scan not found for the requested team.",
        );
      }

      const deleted = await this.repository.deleteById(input.teamId, input.id);
      if (!deleted) {
        throw new MetricDriftServiceError(
          404,
          "SCAN_NOT_FOUND",
          "Metric drift scan not found for the requested team.",
        );
      }

      this.circuitBreaker.recordSuccess(input.teamId);
      const event = buildCloudEvent(existing, actorUserId, "SCAN_DELETED");
      return {
        deleted: true,
        id: input.id,
        teamId: input.teamId,
        event,
      };
    } catch (error) {
      if (error instanceof MetricDriftServiceError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(input.teamId, this.now());
      throw error;
    }
  }
}
