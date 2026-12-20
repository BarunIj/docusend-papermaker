import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  computeSnapshotAuditChecksum,
  verifySnapshotAuditChecksum,
} from "./crypto";
import {
  PrismaCiQualityRepository,
  type CiQualityRepository,
} from "./repository";
import {
  CI_QUALITY_CLOUD_EVENT_SOURCE,
  CI_QUALITY_CLOUD_EVENT_TYPE,
  CiQualityServiceError,
  type CiQualityCloudEventData,
  type CiQualityDeleteResult,
  type CiQualityGateThresholds,
  type CiQualityListResult,
  type CiQualityMutationResult,
  type CiQualityPayload,
  type CiQualitySnapshotRecord,
  type CiQualityStatus,
  type ContractCheckEntry,
  type CreateCiQualitySnapshotInput,
  type DeleteCiQualitySnapshotInput,
  type IdorFuzzMatrixEntry,
  type ListCiQualitySnapshotsFilter,
  type UpdateCiQualitySnapshotInput,
} from "./types";

export const DEFAULT_CI_QUALITY_THRESHOLDS: CiQualityGateThresholds = {
  minIdorFuzzScore: 100,
  maxP95LatencyMs: 500,
  maxFailCount: 0,
};

export function computeIdorFuzzScore(
  idorMatrix?: IdorFuzzMatrixEntry[],
  fallbackScore?: number,
): number {
  if (idorMatrix && idorMatrix.length > 0) {
    const blockedCount = idorMatrix.filter((entry) => entry.blocked).length;
    return Math.round((blockedCount / idorMatrix.length) * 10_000) / 100;
  }
  if (typeof fallbackScore === "number" && Number.isFinite(fallbackScore)) {
    return Math.max(0, Math.min(100, Math.round(fallbackScore * 100) / 100));
  }
  return 100;
}

export function evaluateFailClosedGate(params: {
  passCount: number;
  failCount: number;
  idorFuzzScore: number;
  p95LatencyMs: number;
  contractChecks?: ContractCheckEntry[];
  thresholds?: Partial<CiQualityGateThresholds>;
}): {
  status: CiQualityStatus;
  thresholds: CiQualityGateThresholds;
  gateReasons: string[];
} {
  const thresholds: CiQualityGateThresholds = {
    minIdorFuzzScore:
      params.thresholds?.minIdorFuzzScore ??
      DEFAULT_CI_QUALITY_THRESHOLDS.minIdorFuzzScore,
    maxP95LatencyMs:
      params.thresholds?.maxP95LatencyMs ??
      DEFAULT_CI_QUALITY_THRESHOLDS.maxP95LatencyMs,
    maxFailCount:
      params.thresholds?.maxFailCount ??
      DEFAULT_CI_QUALITY_THRESHOLDS.maxFailCount,
  };

  const gateReasons: string[] = [];

  if (params.passCount === 0 && params.failCount === 0) {
    gateReasons.push(
      "Fail-closed: empty test execution (passCount=0, failCount=0).",
    );
  }
  if (params.failCount > thresholds.maxFailCount) {
    gateReasons.push(
      `Fail-closed: failCount (${params.failCount}) exceeds maxFailCount (${thresholds.maxFailCount}).`,
    );
  }
  if (params.idorFuzzScore < thresholds.minIdorFuzzScore) {
    gateReasons.push(
      `Fail-closed: idorFuzzScore (${params.idorFuzzScore}) below minIdorFuzzScore (${thresholds.minIdorFuzzScore}).`,
    );
  }
  if (params.p95LatencyMs > thresholds.maxP95LatencyMs) {
    gateReasons.push(
      `Fail-closed: p95LatencyMs (${params.p95LatencyMs}ms) exceeds maxP95LatencyMs (${thresholds.maxP95LatencyMs}ms).`,
    );
  }

  const failedContracts = (params.contractChecks ?? []).filter(
    (check) => !check.passed,
  );
  if (failedContracts.length > 0) {
    gateReasons.push(
      `Fail-closed: ${failedContracts.length} contract check(s) failed (${failedContracts.map((c) => c.name).join(", ")}).`,
    );
  }

  const status: CiQualityStatus =
    gateReasons.length === 0 ? "PASSED" : "FAILED";
  return { status, thresholds, gateReasons };
}

export function verifySnapshotIntegrity(
  snapshot: CiQualitySnapshotRecord,
): boolean {
  return verifySnapshotAuditChecksum(
    {
      teamId: snapshot.teamId,
      idempotencyKey: snapshot.idempotencyKey,
      suiteName: snapshot.suiteName,
      passCount: snapshot.passCount,
      failCount: snapshot.failCount,
      idorFuzzScore: snapshot.idorFuzzScore,
      p95LatencyMs: snapshot.p95LatencyMs,
      status: snapshot.status,
      version: snapshot.version,
      payloadJson: snapshot.payloadJson,
      createdByUserId: snapshot.createdByUserId,
    },
    snapshot.auditChecksum,
  );
}

export interface CiQualityServiceOptions {
  repository?: CiQualityRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  now?: () => number;
}

export class CiQualityService {
  private readonly repository: CiQualityRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly now: () => number;

  constructor(options: CiQualityServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaCiQualityRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.now = options.now ?? (() => Date.now());
  }

  private enforceTenantGuards(teamId: string): void {
    const nowMs = this.now();
    const rate = this.rateLimiter.consume(teamId, 1, nowMs);
    if (!rate.allowed) {
      throw new CiQualityServiceError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Tenant rate limit exceeded for team ${teamId}. Retry after ${rate.retryAfterSec}s.`,
        { retryAfterSec: rate.retryAfterSec },
      );
    }
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new CiQualityServiceError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        `CI quality service circuit breaker is open for team ${teamId}.`,
      );
    }
  }

  private async executeWithCircuitBreaker<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof CiQualityServiceError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw new CiQualityServiceError(
        503,
        "REPOSITORY_UNAVAILABLE",
        "CI quality persistence layer temporarily unavailable.",
        {
          details: {
            cause: error instanceof Error ? error.message : String(error),
          },
        },
      );
    }
  }

  private buildCloudEvent(
    action: CiQualityCloudEventData["action"],
    snapshot: CiQualitySnapshotRecord,
    actorUserId: string,
  ) {
    return createCloudEvent<CiQualityCloudEventData>({
      type: CI_QUALITY_CLOUD_EVENT_TYPE,
      source: CI_QUALITY_CLOUD_EVENT_SOURCE,
      subject: `teams/${snapshot.teamId}/ci-quality/${snapshot.id}`,
      data: {
        action,
        teamId: snapshot.teamId,
        snapshotId: snapshot.id,
        suiteName: snapshot.suiteName,
        status: snapshot.status,
        version: snapshot.version,
        idorFuzzScore: snapshot.idorFuzzScore,
        p95LatencyMs: snapshot.p95LatencyMs,
        passCount: snapshot.passCount,
        failCount: snapshot.failCount,
        auditChecksum: snapshot.auditChecksum,
        actorUserId,
      },
    });
  }

  async listSnapshots(
    filter: ListCiQualitySnapshotsFilter,
  ): Promise<CiQualityListResult> {
    this.enforceTenantGuards(filter.teamId);

    const rows = await this.executeWithCircuitBreaker(filter.teamId, () =>
      this.repository.listByTeam(filter),
    );

    const snapshots = rows.map((row) => ({
      ...row,
      checksumValid: verifySnapshotIntegrity(row),
    }));

    const total = snapshots.length;
    const passed = snapshots.filter((s) => s.status === "PASSED").length;
    const failed = total - passed;
    const averageIdorFuzzScore =
      total > 0
        ? Math.round(
            (snapshots.reduce((acc, s) => acc + s.idorFuzzScore, 0) / total) *
              100,
          ) / 100
        : 0;
    const maxP95LatencyMs =
      total > 0 ? Math.max(...snapshots.map((s) => s.p95LatencyMs)) : 0;
    const checksumMismatchCount = snapshots.filter(
      (s) => !s.checksumValid,
    ).length;

    return {
      snapshots,
      summary: {
        total,
        passed,
        failed,
        averageIdorFuzzScore,
        maxP95LatencyMs,
        checksumMismatchCount,
      },
    };
  }

  async getSnapshot(
    teamId: string,
    id: string,
  ): Promise<CiQualitySnapshotRecord & { checksumValid: boolean }> {
    this.enforceTenantGuards(teamId);

    const snapshot = await this.executeWithCircuitBreaker(teamId, () =>
      this.repository.findById(teamId, id),
    );
    if (!snapshot) {
      throw new CiQualityServiceError(
        404,
        "SNAPSHOT_NOT_FOUND",
        `CI quality snapshot "${id}" was not found for team "${teamId}".`,
      );
    }

    return {
      ...snapshot,
      checksumValid: verifySnapshotIntegrity(snapshot),
    };
  }

  async createSnapshot(
    input: CreateCiQualitySnapshotInput,
    actorUserId: string,
  ): Promise<CiQualityMutationResult> {
    this.enforceTenantGuards(input.teamId);

    const existing = await this.executeWithCircuitBreaker(input.teamId, () =>
      this.repository.findByIdempotencyKey(input.teamId, input.idempotencyKey),
    );
    if (existing) {
      const checksumValid = verifySnapshotIntegrity(existing);
      return {
        snapshot: existing,
        idempotentReplay: true,
        checksumValid,
        cloudEvent: this.buildCloudEvent("replayed", existing, actorUserId),
      };
    }

    const idorMatrix = input.idorMatrix ?? [];
    const contractChecks = input.contractChecks ?? [];
    const idorFuzzScore = computeIdorFuzzScore(idorMatrix, input.idorFuzzScore);
    const evaluation = evaluateFailClosedGate({
      passCount: input.passCount,
      failCount: input.failCount,
      idorFuzzScore,
      p95LatencyMs: input.p95LatencyMs,
      contractChecks,
      thresholds: input.thresholds,
    });

    const payloadJson: CiQualityPayload = {
      ...(input.commitSha ? { commitSha: input.commitSha } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.environment ? { environment: input.environment } : {}),
      idorMatrix,
      contractChecks,
      thresholds: evaluation.thresholds,
      gateReasons: evaluation.gateReasons,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    };

    const version = 1;
    const auditChecksum = computeSnapshotAuditChecksum({
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      suiteName: input.suiteName,
      passCount: input.passCount,
      failCount: input.failCount,
      idorFuzzScore,
      p95LatencyMs: input.p95LatencyMs,
      status: evaluation.status,
      version,
      payloadJson: payloadJson as unknown as Record<string, unknown>,
      createdByUserId: actorUserId,
    });

    const created = await this.executeWithCircuitBreaker(input.teamId, () =>
      this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        suiteName: input.suiteName,
        passCount: input.passCount,
        failCount: input.failCount,
        idorFuzzScore,
        p95LatencyMs: input.p95LatencyMs,
        status: evaluation.status,
        version,
        auditChecksum,
        payloadJson: payloadJson as unknown as Record<string, unknown>,
        createdByUserId: actorUserId,
      }),
    );

    return {
      snapshot: created,
      idempotentReplay: false,
      checksumValid: true,
      cloudEvent: this.buildCloudEvent("created", created, actorUserId),
    };
  }

  async updateSnapshot(
    input: UpdateCiQualitySnapshotInput,
    actorUserId: string,
  ): Promise<CiQualityMutationResult> {
    this.enforceTenantGuards(input.teamId);

    const existing = await this.executeWithCircuitBreaker(input.teamId, () =>
      this.repository.findById(input.teamId, input.id),
    );
    if (!existing) {
      throw new CiQualityServiceError(
        404,
        "SNAPSHOT_NOT_FOUND",
        `CI quality snapshot "${input.id}" was not found for team "${input.teamId}".`,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new CiQualityServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected version ${input.expectedVersion}, found version ${existing.version}.`,
        {
          details: {
            expectedVersion: input.expectedVersion,
            currentVersion: existing.version,
          },
        },
      );
    }

    const existingPayload = existing.payloadJson as Partial<CiQualityPayload>;
    const suiteName = input.suiteName ?? existing.suiteName;
    const passCount = input.passCount ?? existing.passCount;
    const failCount = input.failCount ?? existing.failCount;
    const p95LatencyMs = input.p95LatencyMs ?? existing.p95LatencyMs;
    const idorMatrix = input.idorMatrix ?? existingPayload.idorMatrix ?? [];
    const contractChecks =
      input.contractChecks ?? existingPayload.contractChecks ?? [];
    const mergedThresholds: Partial<CiQualityGateThresholds> = {
      ...(existingPayload.thresholds ?? {}),
      ...(input.thresholds ?? {}),
    };

    const idorFuzzScore =
      input.idorMatrix !== undefined
        ? computeIdorFuzzScore(idorMatrix, input.idorFuzzScore)
        : input.idorFuzzScore !== undefined
          ? computeIdorFuzzScore(undefined, input.idorFuzzScore)
          : existing.idorFuzzScore;

    const evaluation = evaluateFailClosedGate({
      passCount,
      failCount,
      idorFuzzScore,
      p95LatencyMs,
      contractChecks,
      thresholds: mergedThresholds,
    });

    const nextPayload: CiQualityPayload = {
      ...((input.commitSha ?? existingPayload.commitSha)
        ? { commitSha: input.commitSha ?? existingPayload.commitSha }
        : {}),
      ...((input.branch ?? existingPayload.branch)
        ? { branch: input.branch ?? existingPayload.branch }
        : {}),
      ...((input.environment ?? existingPayload.environment)
        ? { environment: input.environment ?? existingPayload.environment }
        : {}),
      idorMatrix,
      contractChecks,
      thresholds: evaluation.thresholds,
      gateReasons: evaluation.gateReasons,
      ...((input.metadata ?? existingPayload.metadata)
        ? { metadata: input.metadata ?? existingPayload.metadata }
        : {}),
    };

    const nextVersion = existing.version + 1;
    const auditChecksum = computeSnapshotAuditChecksum({
      teamId: existing.teamId,
      idempotencyKey: existing.idempotencyKey,
      suiteName,
      passCount,
      failCount,
      idorFuzzScore,
      p95LatencyMs,
      status: evaluation.status,
      version: nextVersion,
      payloadJson: nextPayload as unknown as Record<string, unknown>,
      createdByUserId: existing.createdByUserId,
    });

    const updated = await this.executeWithCircuitBreaker(input.teamId, () =>
      this.repository.updateWithVersion({
        teamId: existing.teamId,
        id: existing.id,
        expectedVersion: input.expectedVersion,
        suiteName,
        passCount,
        failCount,
        idorFuzzScore,
        p95LatencyMs,
        status: evaluation.status,
        nextVersion,
        auditChecksum,
        payloadJson: nextPayload as unknown as Record<string, unknown>,
      }),
    );

    if (!updated) {
      throw new CiQualityServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict while updating snapshot "${input.id}".`,
        { details: { expectedVersion: input.expectedVersion } },
      );
    }

    return {
      snapshot: updated,
      idempotentReplay: false,
      checksumValid: true,
      cloudEvent: this.buildCloudEvent("updated", updated, actorUserId),
    };
  }

  async deleteSnapshot(
    input: DeleteCiQualitySnapshotInput,
    actorUserId: string,
  ): Promise<CiQualityDeleteResult> {
    this.enforceTenantGuards(input.teamId);

    const existing = await this.executeWithCircuitBreaker(input.teamId, () =>
      this.repository.findById(input.teamId, input.id),
    );
    if (!existing) {
      throw new CiQualityServiceError(
        404,
        "SNAPSHOT_NOT_FOUND",
        `CI quality snapshot "${input.id}" was not found for team "${input.teamId}".`,
      );
    }

    if (
      input.expectedVersion !== undefined &&
      existing.version !== input.expectedVersion
    ) {
      throw new CiQualityServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected version ${input.expectedVersion}, found version ${existing.version}.`,
        {
          details: {
            expectedVersion: input.expectedVersion,
            currentVersion: existing.version,
          },
        },
      );
    }

    const deleted = await this.executeWithCircuitBreaker(input.teamId, () =>
      this.repository.deleteById(input.teamId, input.id, input.expectedVersion),
    );
    if (!deleted) {
      throw new CiQualityServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Snapshot "${input.id}" could not be deleted due to a concurrent update.`,
      );
    }

    return {
      deleted: true,
      id: existing.id,
      teamId: existing.teamId,
      cloudEvent: this.buildCloudEvent("deleted", existing, actorUserId),
    };
  }
}
