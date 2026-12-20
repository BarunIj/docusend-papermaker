import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import {
  computeAssignmentAuditChecksum,
  computeStickyBucketScore,
  resolveDeterministicVariant,
} from "./crypto";
import {
  type FeatureFlagsRepository,
  PrismaFeatureFlagsRepository,
} from "./repository";
import {
  type AssignFeatureFlagResult,
  type CreateAssignmentInput,
  type DeleteAssignmentInput,
  type DeleteFeatureFlagResult,
  type ExperimentAssignmentRecord,
  FEATURE_FLAGS_EVENT_SOURCE,
  FEATURE_FLAGS_EVENT_TYPE,
  FEATURE_FLAGS_FEATURE_ID,
  type FeatureFlagCloudEvent,
  FeatureFlagsError,
  type ListAssignmentsFilter,
  type ListFeatureFlagsResult,
  type UpdateAssignmentInput,
  type UpdateFeatureFlagResult,
} from "./types";

export interface FeatureFlagsServiceOptions {
  repository?: FeatureFlagsRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  nowMs?: () => number;
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "P2002";
}

function isEnvConfigError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "EnvConfigError" ||
      (error as { code?: unknown }).code === "ENV_CONFIG_ERROR")
  );
}

export class FeatureFlagsService {
  private readonly repository: FeatureFlagsRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly nowMs: () => number;

  constructor(options: FeatureFlagsServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaFeatureFlagsRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.nowMs());
    if (!decision.allowed) {
      throw new FeatureFlagsError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team "${teamId}". Retry after ${decision.retryAfterSec}s.`,
        { retryAfterSec: decision.retryAfterSec },
      );
    }
  }

  private buildCloudEvent(
    action: "assigned" | "updated" | "deleted",
    record: ExperimentAssignmentRecord,
    actorUserId: string,
  ): FeatureFlagCloudEvent {
    return createCloudEvent({
      type: FEATURE_FLAGS_EVENT_TYPE,
      source: FEATURE_FLAGS_EVENT_SOURCE,
      subject: `team/${record.teamId}/flag/${record.flagKey}/assignment/${record.id}`,
      data: {
        featureId: FEATURE_FLAGS_FEATURE_ID,
        action,
        teamId: record.teamId,
        assignmentId: record.id,
        flagKey: record.flagKey,
        subjectKey: record.subjectKey,
        variant: record.variant,
        rolloutPct: record.rolloutPct,
        bucketScore: record.bucketScore,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
        actorUserId,
      },
    });
  }

  async listAssignments(
    filter: ListAssignmentsFilter,
  ): Promise<ListFeatureFlagsResult> {
    this.enforceRateLimit(filter.teamId);

    const now = this.nowMs();
    if (this.circuitBreaker.isOpen(filter.teamId, now)) {
      return {
        featureId: FEATURE_FLAGS_FEATURE_ID,
        teamId: filter.teamId,
        items: [],
        degraded: true,
        circuitOpen: true,
      };
    }

    try {
      const items = await this.repository.listByTeam(filter);
      this.circuitBreaker.recordSuccess(filter.teamId);
      return {
        featureId: FEATURE_FLAGS_FEATURE_ID,
        teamId: filter.teamId,
        items,
        degraded: false,
        circuitOpen: false,
      };
    } catch (error) {
      if (error instanceof FeatureFlagsError || isEnvConfigError(error)) {
        throw error;
      }
      const opened = this.circuitBreaker.recordFailure(
        filter.teamId,
        this.nowMs(),
      );
      if (opened) {
        return {
          featureId: FEATURE_FLAGS_FEATURE_ID,
          teamId: filter.teamId,
          items: [],
          degraded: true,
          circuitOpen: true,
        };
      }
      throw new FeatureFlagsError(
        503,
        "STORAGE_UNAVAILABLE",
        "Failed to read feature flag assignments.",
      );
    }
  }

  async assignFeatureFlag(
    input: CreateAssignmentInput,
  ): Promise<AssignFeatureFlagResult> {
    this.enforceRateLimit(input.teamId);

    const now = this.nowMs();
    if (this.circuitBreaker.isOpen(input.teamId, now)) {
      throw new FeatureFlagsError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "Feature flags storage circuit breaker is open. Please retry shortly.",
      );
    }

    try {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        this.circuitBreaker.recordSuccess(input.teamId);
        return {
          assignment: existing,
          replayed: true,
          event: this.buildCloudEvent(
            "assigned",
            existing,
            input.createdByUserId,
          ),
        };
      }

      const rolloutPct = input.rolloutPct ?? 50;
      const status = input.status ?? "ACTIVE";
      const bucketScore = computeStickyBucketScore(
        input.teamId,
        input.flagKey,
        input.subjectKey,
      );
      const variant = resolveDeterministicVariant(
        bucketScore,
        rolloutPct,
        input.treatmentVariant ?? "treatment",
        input.controlVariant ?? "control",
      );
      const version = 1;
      const auditChecksum = computeAssignmentAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          flagKey: input.flagKey,
          subjectKey: input.subjectKey,
          variant,
          rolloutPct,
          bucketScore,
          status,
          version,
        },
        this.signingSecret,
      );

      let created: ExperimentAssignmentRecord;
      try {
        created = await this.repository.create({
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          flagKey: input.flagKey,
          subjectKey: input.subjectKey,
          variant,
          rolloutPct,
          bucketScore,
          status,
          version,
          auditChecksum,
          payloadJson: input.payloadJson ?? {},
          createdByUserId: input.createdByUserId,
        });
      } catch (createError) {
        if (isUniqueConstraintError(createError)) {
          const raced = await this.repository.findByIdempotencyKey(
            input.teamId,
            input.idempotencyKey,
          );
          if (raced) {
            this.circuitBreaker.recordSuccess(input.teamId);
            return {
              assignment: raced,
              replayed: true,
              event: this.buildCloudEvent(
                "assigned",
                raced,
                input.createdByUserId,
              ),
            };
          }
        }
        throw createError;
      }

      this.circuitBreaker.recordSuccess(input.teamId);
      return {
        assignment: created,
        replayed: false,
        event: this.buildCloudEvent("assigned", created, input.createdByUserId),
      };
    } catch (error) {
      if (error instanceof FeatureFlagsError || isEnvConfigError(error)) {
        throw error;
      }
      this.circuitBreaker.recordFailure(input.teamId, this.nowMs());
      throw new FeatureFlagsError(
        503,
        "STORAGE_UNAVAILABLE",
        "Failed to persist feature flag assignment.",
      );
    }
  }

  async updateAssignment(
    input: UpdateAssignmentInput,
    actorUserId: string,
  ): Promise<UpdateFeatureFlagResult> {
    this.enforceRateLimit(input.teamId);

    const now = this.nowMs();
    if (this.circuitBreaker.isOpen(input.teamId, now)) {
      throw new FeatureFlagsError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "Feature flags storage circuit breaker is open. Please retry shortly.",
      );
    }

    try {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new FeatureFlagsError(
          404,
          "ASSIGNMENT_NOT_FOUND",
          `Assignment "${input.id}" was not found for team "${input.teamId}".`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new FeatureFlagsError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
        );
      }

      const nextRolloutPct = input.rolloutPct ?? existing.rolloutPct;
      const nextStatus = input.status ?? existing.status;
      const nextVariant =
        input.variant ??
        (input.rolloutPct !== undefined
          ? resolveDeterministicVariant(
              existing.bucketScore,
              nextRolloutPct,
              input.treatmentVariant ?? "treatment",
              input.controlVariant ?? "control",
            )
          : existing.variant);
      const nextVersion = existing.version + 1;
      const nextPayloadJson = input.payloadJson ?? existing.payloadJson;

      const auditChecksum = computeAssignmentAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          flagKey: existing.flagKey,
          subjectKey: existing.subjectKey,
          variant: nextVariant,
          rolloutPct: nextRolloutPct,
          bucketScore: existing.bucketScore,
          status: nextStatus,
          version: nextVersion,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateWithOptimisticLock({
        teamId: existing.teamId,
        id: existing.id,
        expectedVersion: input.expectedVersion,
        variant: nextVariant,
        rolloutPct: nextRolloutPct,
        status: nextStatus,
        nextVersion,
        auditChecksum,
        payloadJson: nextPayloadJson,
      });

      if (!updated) {
        throw new FeatureFlagsError(
          409,
          "VERSION_CONFLICT",
          "Optimistic lock conflict: assignment was modified concurrently.",
        );
      }

      this.circuitBreaker.recordSuccess(input.teamId);
      return {
        assignment: updated,
        event: this.buildCloudEvent("updated", updated, actorUserId),
      };
    } catch (error) {
      if (error instanceof FeatureFlagsError || isEnvConfigError(error)) {
        throw error;
      }
      this.circuitBreaker.recordFailure(input.teamId, this.nowMs());
      throw new FeatureFlagsError(
        503,
        "STORAGE_UNAVAILABLE",
        "Failed to update feature flag assignment.",
      );
    }
  }

  async deleteAssignment(
    input: DeleteAssignmentInput,
    actorUserId: string,
  ): Promise<DeleteFeatureFlagResult> {
    this.enforceRateLimit(input.teamId);

    const now = this.nowMs();
    if (this.circuitBreaker.isOpen(input.teamId, now)) {
      throw new FeatureFlagsError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "Feature flags storage circuit breaker is open. Please retry shortly.",
      );
    }

    try {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new FeatureFlagsError(
          404,
          "ASSIGNMENT_NOT_FOUND",
          `Assignment "${input.id}" was not found for team "${input.teamId}".`,
        );
      }

      const deleted = await this.repository.deleteById(input.teamId, input.id);
      if (!deleted) {
        throw new FeatureFlagsError(
          404,
          "ASSIGNMENT_NOT_FOUND",
          `Assignment "${input.id}" was not found for team "${input.teamId}".`,
        );
      }

      this.circuitBreaker.recordSuccess(input.teamId);
      return {
        deleted: true,
        id: existing.id,
        teamId: existing.teamId,
        event: this.buildCloudEvent("deleted", existing, actorUserId),
      };
    } catch (error) {
      if (error instanceof FeatureFlagsError || isEnvConfigError(error)) {
        throw error;
      }
      this.circuitBreaker.recordFailure(input.teamId, this.nowMs());
      throw new FeatureFlagsError(
        503,
        "STORAGE_UNAVAILABLE",
        "Failed to delete feature flag assignment.",
      );
    }
  }
}

let defaultServiceInstance: FeatureFlagsService | null = null;

export function getDefaultFeatureFlagsService(): FeatureFlagsService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = new FeatureFlagsService();
  }
  return defaultServiceInstance;
}
