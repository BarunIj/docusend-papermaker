import {
  type CloudEventEnvelope,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import { computeEntitlementAuditChecksum } from "./crypto";
import type { BillingEntitlementsRepository } from "./repository";
import {
  BILLING_ENTITLEMENTS_EVENT_SOURCE,
  BILLING_ENTITLEMENTS_EVENT_TYPE,
  BILLING_ENTITLEMENTS_FEATURE_ID,
  type BillingEntitlementEventAction,
  type BillingEntitlementEventData,
  type BillingEntitlementRecord,
  BillingEntitlementServiceError,
  type BillingEntitlementsListResult,
  type CreateBillingEntitlementInput,
  type DeleteBillingEntitlementInput,
  type EntitlementCheckResult,
  type ListBillingEntitlementsQuery,
  type UpdateBillingEntitlementInput,
  type UsageAggregationSummary,
} from "./types";

export function calculateOverageUnits(
  quotaLimit: number,
  usedUnits: number,
): number {
  const safeQuota = Math.max(0, Math.floor(quotaLimit));
  const safeUsed = Math.max(0, Math.floor(usedUnits));
  return Math.max(0, safeUsed - safeQuota);
}

export function aggregateUsageByMeter(
  records: BillingEntitlementRecord[],
  window?: { start?: string; end?: string },
): UsageAggregationSummary[] {
  const windowStartMs = window?.start ? Date.parse(window.start) : null;
  const windowEndMs = window?.end ? Date.parse(window.end) : null;

  const grouped = new Map<
    string,
    {
      totalQuotaLimit: number;
      totalUsedUnits: number;
      activeCount: number;
      entitlementCount: number;
    }
  >();

  for (const record of records) {
    const recStartMs = Date.parse(record.periodStart);
    const recEndMs = Date.parse(record.periodEnd);

    if (
      windowStartMs !== null &&
      !Number.isNaN(windowStartMs) &&
      recEndMs < windowStartMs
    ) {
      continue;
    }
    if (
      windowEndMs !== null &&
      !Number.isNaN(windowEndMs) &&
      recStartMs > windowEndMs
    ) {
      continue;
    }

    const existing = grouped.get(record.meterKey) ?? {
      totalQuotaLimit: 0,
      totalUsedUnits: 0,
      activeCount: 0,
      entitlementCount: 0,
    };

    existing.totalQuotaLimit += record.quotaLimit;
    existing.totalUsedUnits += record.usedUnits;
    existing.entitlementCount += 1;
    if (record.status === "ACTIVE") {
      existing.activeCount += 1;
    }

    grouped.set(record.meterKey, existing);
  }

  const summaries: UsageAggregationSummary[] = [];
  for (const [meterKey, agg] of grouped.entries()) {
    const overageUnits = calculateOverageUnits(
      agg.totalQuotaLimit,
      agg.totalUsedUnits,
    );
    const remainingUnits = Math.max(
      0,
      agg.totalQuotaLimit - agg.totalUsedUnits,
    );
    const utilizationPct =
      agg.totalQuotaLimit > 0
        ? Math.round((agg.totalUsedUnits / agg.totalQuotaLimit) * 10000) / 100
        : agg.totalUsedUnits > 0
          ? 100
          : 0;

    summaries.push({
      meterKey,
      totalQuotaLimit: agg.totalQuotaLimit,
      totalUsedUnits: agg.totalUsedUnits,
      remainingUnits,
      overageUnits,
      utilizationPct,
      isOverQuota: agg.totalUsedUnits > agg.totalQuotaLimit,
      activeCount: agg.activeCount,
      entitlementCount: agg.entitlementCount,
    });
  }

  return summaries.sort((a, b) => a.meterKey.localeCompare(b.meterKey));
}

export function evaluateEntitlementCheck(
  records: BillingEntitlementRecord[],
  params: {
    meterKey: string;
    requestedUnits: number;
    allowOverage?: boolean;
    atTime?: string;
  },
): EntitlementCheckResult {
  const { meterKey, allowOverage = false } = params;
  const requestedUnits = Math.max(0, Math.floor(params.requestedUnits));
  const nowMs = params.atTime ? Date.parse(params.atTime) : Date.now();

  const matching = records.filter((rec) => rec.meterKey === meterKey);
  if (matching.length === 0) {
    return {
      allowed: false,
      reason: "NO_ENTITLEMENT",
      meterKey,
      requestedUnits,
      projectedUsedUnits: requestedUnits,
      quotaLimit: 0,
      remainingUnits: 0,
      overageUnits: requestedUnits,
      status: null,
    };
  }

  const inPeriod = matching.filter((rec) => {
    const startMs = Date.parse(rec.periodStart);
    const endMs = Date.parse(rec.periodEnd);
    return nowMs >= startMs && nowMs <= endMs;
  });

  if (inPeriod.length === 0) {
    const latest = matching[0];
    return {
      allowed: false,
      reason: "OUTSIDE_BILLING_PERIOD",
      meterKey,
      requestedUnits,
      projectedUsedUnits: latest.usedUnits + requestedUnits,
      quotaLimit: latest.quotaLimit,
      remainingUnits: Math.max(0, latest.quotaLimit - latest.usedUnits),
      overageUnits: calculateOverageUnits(
        latest.quotaLimit,
        latest.usedUnits + requestedUnits,
      ),
      status: latest.status,
    };
  }

  const active = inPeriod.find((rec) => rec.status === "ACTIVE");
  if (!active) {
    const blocked = inPeriod[0];
    return {
      allowed: false,
      reason: "STATUS_BLOCKED",
      meterKey,
      requestedUnits,
      projectedUsedUnits: blocked.usedUnits + requestedUnits,
      quotaLimit: blocked.quotaLimit,
      remainingUnits: Math.max(0, blocked.quotaLimit - blocked.usedUnits),
      overageUnits: calculateOverageUnits(
        blocked.quotaLimit,
        blocked.usedUnits + requestedUnits,
      ),
      status: blocked.status,
    };
  }

  const projectedUsedUnits = active.usedUnits + requestedUnits;
  const overageUnits = calculateOverageUnits(
    active.quotaLimit,
    projectedUsedUnits,
  );
  const remainingUnits = Math.max(0, active.quotaLimit - projectedUsedUnits);

  if (projectedUsedUnits <= active.quotaLimit) {
    return {
      allowed: true,
      reason: "WITHIN_QUOTA",
      meterKey,
      requestedUnits,
      projectedUsedUnits,
      quotaLimit: active.quotaLimit,
      remainingUnits,
      overageUnits: 0,
      status: active.status,
    };
  }

  if (allowOverage) {
    return {
      allowed: true,
      reason: "OVERAGE_ALLOWED",
      meterKey,
      requestedUnits,
      projectedUsedUnits,
      quotaLimit: active.quotaLimit,
      remainingUnits: 0,
      overageUnits,
      status: active.status,
    };
  }

  return {
    allowed: false,
    reason: "QUOTA_EXCEEDED",
    meterKey,
    requestedUnits,
    projectedUsedUnits,
    quotaLimit: active.quotaLimit,
    remainingUnits: 0,
    overageUnits,
    status: active.status,
  };
}

export function buildBillingEntitlementCloudEvent(
  action: BillingEntitlementEventAction,
  record: BillingEntitlementRecord,
  actorUserId: string,
): CloudEventEnvelope<BillingEntitlementEventData> {
  return createCloudEvent<BillingEntitlementEventData>({
    type: BILLING_ENTITLEMENTS_EVENT_TYPE,
    source: BILLING_ENTITLEMENTS_EVENT_SOURCE,
    subject: `team/${record.teamId}/billing-entitlements/${record.id}`,
    data: {
      featureId: BILLING_ENTITLEMENTS_FEATURE_ID,
      action,
      actorUserId,
      teamId: record.teamId,
      entitlementId: record.id,
      meterKey: record.meterKey,
      planTier: record.planTier,
      quotaLimit: record.quotaLimit,
      usedUnits: record.usedUnits,
      overageUnits: calculateOverageUnits(record.quotaLimit, record.usedUnits),
      status: record.status,
      version: record.version,
      auditChecksum: record.auditChecksum,
    },
  });
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const maybeCode = (error as { code?: unknown }).code;
  return maybeCode === "P2002";
}

export interface BillingEntitlementsServiceOptions {
  repository: BillingEntitlementsRepository;
  signingSecret?: string;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  now?: () => number;
}

export interface CreateEntitlementResult {
  record: BillingEntitlementRecord;
  created: boolean;
  idempotentReplay: boolean;
  event: CloudEventEnvelope<BillingEntitlementEventData>;
}

export interface UpdateEntitlementResult {
  record: BillingEntitlementRecord;
  event: CloudEventEnvelope<BillingEntitlementEventData>;
}

export interface DeleteEntitlementResult {
  deletedId: string;
  teamId: string;
  event: CloudEventEnvelope<BillingEntitlementEventData>;
}

export class BillingEntitlementsService {
  private readonly repository: BillingEntitlementsRepository;
  private readonly signingSecret?: string;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly now: () => number;

  constructor(options: BillingEntitlementsServiceOptions) {
    this.repository = options.repository;
    this.signingSecret = options.signingSecret;
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.now = options.now ?? (() => Date.now());
  }

  private assertTenantGuards(teamId: string): void {
    const trimmed = teamId.trim();
    if (!trimmed) {
      throw new BillingEntitlementServiceError(
        400,
        "MISSING_TEAM_ID",
        "A valid teamId is required.",
      );
    }

    const nowMs = this.now();
    const limitResult = this.rateLimiter.consume(trimmed, 1, nowMs);
    if (!limitResult.allowed) {
      throw new BillingEntitlementServiceError(
        429,
        "RATE_LIMITED",
        "Rate limit exceeded for billing entitlements.",
        {
          retryAfterSec: limitResult.retryAfterSec,
          remaining: limitResult.remaining,
        },
      );
    }

    if (this.circuitBreaker.isOpen(trimmed, nowMs)) {
      throw new BillingEntitlementServiceError(
        503,
        "CIRCUIT_OPEN",
        "Billing entitlements service is temporarily degraded for this team.",
        { degraded: true },
      );
    }
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof BillingEntitlementServiceError) {
        if (error.httpStatus >= 500) {
          this.circuitBreaker.recordFailure(teamId, this.now());
        }
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw error;
    }
  }

  private assertTenantOwnership(
    record: BillingEntitlementRecord,
    teamId: string,
  ): void {
    if (record.teamId !== teamId) {
      throw new BillingEntitlementServiceError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Forbidden: billing entitlement does not belong to the requested team.",
      );
    }
  }

  async listEntitlements(
    query: ListBillingEntitlementsQuery,
  ): Promise<BillingEntitlementsListResult> {
    this.assertTenantGuards(query.teamId);
    return this.runWithCircuitBreaker(query.teamId, async () => {
      const { items, total } = await this.repository.list(query);
      for (const item of items) {
        this.assertTenantOwnership(item, query.teamId);
      }
      const aggregates = aggregateUsageByMeter(items, {
        start: query.windowStart,
        end: query.windowEnd,
      });
      return {
        items,
        total,
        aggregates,
      };
    });
  }

  async createEntitlement(
    input: CreateBillingEntitlementInput,
  ): Promise<CreateEntitlementResult> {
    this.assertTenantGuards(input.teamId);
    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        this.assertTenantOwnership(existing, input.teamId);
        return {
          record: existing,
          created: false,
          idempotentReplay: true,
          event: buildBillingEntitlementCloudEvent(
            "created",
            existing,
            input.createdByUserId,
          ),
        };
      }

      const planTier = input.planTier ?? "pro";
      const quotaLimit = input.quotaLimit ?? 1000;
      const usedUnits = input.usedUnits ?? 0;
      const status = input.status ?? "ACTIVE";
      const payloadJson = input.payloadJson ?? {};
      const periodStart = new Date(input.periodStart);
      const periodEnd = new Date(input.periodEnd);

      const auditChecksum = computeEntitlementAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          planTier,
          meterKey: input.meterKey,
          quotaLimit,
          usedUnits,
          periodStart: periodStart.toISOString(),
          periodEnd: periodEnd.toISOString(),
          status,
          version: 1,
          payloadJson,
        },
        this.signingSecret,
      );

      try {
        const created = await this.repository.create({
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          planTier,
          meterKey: input.meterKey,
          quotaLimit,
          usedUnits,
          periodStart,
          periodEnd,
          status,
          version: 1,
          auditChecksum,
          payloadJson,
          createdByUserId: input.createdByUserId,
        });

        this.assertTenantOwnership(created, input.teamId);
        return {
          record: created,
          created: true,
          idempotentReplay: false,
          event: buildBillingEntitlementCloudEvent(
            "created",
            created,
            input.createdByUserId,
          ),
        };
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          const replayed = await this.repository.findByIdempotencyKey(
            input.teamId,
            input.idempotencyKey,
          );
          if (replayed) {
            this.assertTenantOwnership(replayed, input.teamId);
            return {
              record: replayed,
              created: false,
              idempotentReplay: true,
              event: buildBillingEntitlementCloudEvent(
                "created",
                replayed,
                input.createdByUserId,
              ),
            };
          }
        }
        throw error;
      }
    });
  }

  async updateEntitlement(
    input: UpdateBillingEntitlementInput,
  ): Promise<UpdateEntitlementResult> {
    this.assertTenantGuards(input.teamId);
    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new BillingEntitlementServiceError(
          404,
          "NOT_FOUND",
          "Billing entitlement not found for this team.",
        );
      }

      this.assertTenantOwnership(existing, input.teamId);

      if (existing.version !== input.expectedVersion) {
        throw new BillingEntitlementServiceError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, found ${existing.version}.`,
          {
            expectedVersion: input.expectedVersion,
            currentVersion: existing.version,
          },
        );
      }

      const nextPlanTier = input.planTier ?? existing.planTier;
      const nextQuotaLimit = input.quotaLimit ?? existing.quotaLimit;
      const nextUsedUnits =
        input.incrementUnits !== undefined
          ? existing.usedUnits + input.incrementUnits
          : (input.usedUnits ?? existing.usedUnits);
      const nextPeriodStart = new Date(
        input.periodStart ?? existing.periodStart,
      );
      const nextPeriodEnd = new Date(input.periodEnd ?? existing.periodEnd);

      if (nextPeriodEnd.getTime() <= nextPeriodStart.getTime()) {
        throw new BillingEntitlementServiceError(
          400,
          "INVALID_BILLING_PERIOD",
          "periodEnd must be strictly after periodStart.",
        );
      }

      const nextStatus = input.status ?? existing.status;
      const nextPayloadJson = input.payloadJson ?? existing.payloadJson;
      const nextVersion = existing.version + 1;

      const auditChecksum = computeEntitlementAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          planTier: nextPlanTier,
          meterKey: existing.meterKey,
          quotaLimit: nextQuotaLimit,
          usedUnits: nextUsedUnits,
          periodStart: nextPeriodStart.toISOString(),
          periodEnd: nextPeriodEnd.toISOString(),
          status: nextStatus,
          version: nextVersion,
          payloadJson: nextPayloadJson,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateOptimistic({
        id: existing.id,
        teamId: existing.teamId,
        expectedVersion: input.expectedVersion,
        nextVersion,
        planTier: nextPlanTier,
        quotaLimit: nextQuotaLimit,
        usedUnits: nextUsedUnits,
        periodStart: nextPeriodStart,
        periodEnd: nextPeriodEnd,
        status: nextStatus,
        auditChecksum,
        payloadJson: nextPayloadJson,
      });

      if (!updated) {
        throw new BillingEntitlementServiceError(
          409,
          "VERSION_CONFLICT",
          "Optimistic lock conflict: entitlement was modified concurrently.",
          { expectedVersion: input.expectedVersion },
        );
      }

      this.assertTenantOwnership(updated, input.teamId);

      const action: BillingEntitlementEventAction =
        input.incrementUnits !== undefined || input.usedUnits !== undefined
          ? "usage_recorded"
          : "updated";

      return {
        record: updated,
        event: buildBillingEntitlementCloudEvent(
          action,
          updated,
          input.updatedByUserId,
        ),
      };
    });
  }

  async deleteEntitlement(
    input: DeleteBillingEntitlementInput,
  ): Promise<DeleteEntitlementResult> {
    this.assertTenantGuards(input.teamId);
    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new BillingEntitlementServiceError(
          404,
          "NOT_FOUND",
          "Billing entitlement not found for this team.",
        );
      }

      this.assertTenantOwnership(existing, input.teamId);

      if (
        input.expectedVersion !== undefined &&
        existing.version !== input.expectedVersion
      ) {
        throw new BillingEntitlementServiceError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, found ${existing.version}.`,
          {
            expectedVersion: input.expectedVersion,
            currentVersion: existing.version,
          },
        );
      }

      const deleted = await this.repository.deleteById(
        input.teamId,
        input.id,
        input.expectedVersion,
      );
      if (!deleted) {
        throw new BillingEntitlementServiceError(
          409,
          "VERSION_CONFLICT",
          "Optimistic lock conflict: entitlement could not be deleted.",
          { expectedVersion: input.expectedVersion },
        );
      }

      return {
        deletedId: existing.id,
        teamId: existing.teamId,
        event: buildBillingEntitlementCloudEvent(
          "deleted",
          existing,
          input.deletedByUserId,
        ),
      };
    });
  }
}
