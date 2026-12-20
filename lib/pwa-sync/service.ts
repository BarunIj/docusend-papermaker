import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";
import {
  computeCursorAuditChecksum,
  resolvePwaSyncSigningSecret,
} from "./crypto";
import type { PwaSyncRepository } from "./repository";
import {
  LIGHTHOUSE_PWA_SLA_MIN,
  PWA_SYNC_EVENT_SOURCE,
  PWA_SYNC_EVENT_TYPE,
  PWA_SYNC_FEATURE_ID,
  PwaSyncError,
  type CreateCursorResult,
  type CreateMobileSyncCursorInput,
  type DeleteCursorResult,
  type ListMobileSyncCursorsFilter,
  type MobileSyncCursorRecord,
  type PwaSyncCloudEvent,
  type PwaSyncCloudEventData,
  type PwaSyncSlaEvaluation,
  type PwaSyncStatus,
  type UpdateCursorResult,
  type UpdateMobileSyncCursorInput,
} from "./types";

export interface PwaSyncServiceOptions {
  repository: PwaSyncRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  now?: () => number;
  signingSecretResolver?: () => string;
}

export function evaluatePwaSyncHealth(input: {
  requestedStatus?: PwaSyncStatus;
  pendingMutations: number;
  lighthouseScore: number;
}): PwaSyncSlaEvaluation {
  const slaCompliant = input.lighthouseScore >= LIGHTHOUSE_PWA_SLA_MIN;
  let reconciledStatus: PwaSyncStatus = input.requestedStatus ?? "SYNCED";
  let degradedReason: string | null = null;

  if (!slaCompliant) {
    degradedReason = `Lighthouse PWA score ${input.lighthouseScore} is below required SLA minimum ${LIGHTHOUSE_PWA_SLA_MIN}.`;
    if (reconciledStatus !== "CONFLICT") {
      reconciledStatus = "DEGRADED";
    }
  } else if (input.pendingMutations > 0 && reconciledStatus === "SYNCED") {
    reconciledStatus = "QUEUED";
  }

  return {
    lighthouseScore: input.lighthouseScore,
    slaMin: LIGHTHOUSE_PWA_SLA_MIN,
    slaCompliant,
    reconciledStatus,
    degradedReason,
  };
}

function buildCloudEvent(
  action: PwaSyncCloudEventData["action"],
  record: MobileSyncCursorRecord,
  actorUserId: string,
  slaCompliant: boolean,
): PwaSyncCloudEvent {
  return createCloudEvent<PwaSyncCloudEventData>({
    type: PWA_SYNC_EVENT_TYPE,
    source: PWA_SYNC_EVENT_SOURCE,
    subject: `${record.teamId}/cursors/${record.id}`,
    data: {
      featureId: PWA_SYNC_FEATURE_ID,
      action,
      teamId: record.teamId,
      actorUserId,
      cursorId: record.id,
      deviceId: record.deviceId,
      status: record.status,
      version: record.version,
      lighthouseScore: record.lighthouseScore,
      slaCompliant,
      pendingMutations: record.pendingMutations,
      pushSubscribed: record.pushSubscribed,
      auditChecksum: record.auditChecksum,
    },
  });
}

export class PwaSyncService {
  private readonly repository: PwaSyncRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly now: () => number;
  private readonly signingSecretResolver: () => string;

  constructor(options: PwaSyncServiceOptions) {
    this.repository = options.repository;
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.now = options.now ?? (() => Date.now());
    this.signingSecretResolver =
      options.signingSecretResolver ?? resolvePwaSyncSigningSecret;
  }

  private assertResilience(teamId: string): void {
    const nowMs = this.now();
    const limit = this.rateLimiter.consume(teamId, 1, nowMs);
    if (!limit.allowed) {
      throw new PwaSyncError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team "${teamId}". Retry after ${limit.retryAfterSec}s.`,
        { retryAfterSec: limit.retryAfterSec, remaining: limit.remaining },
      );
    }
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new PwaSyncError(
        503,
        "CIRCUIT_OPEN",
        `Sync service circuit breaker is open for team "${teamId}".`,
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
    } catch (err) {
      if (err instanceof PwaSyncError && err.httpStatus < 500) {
        throw err;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw err;
    }
  }

  async listCursors(
    filter: ListMobileSyncCursorsFilter,
  ): Promise<MobileSyncCursorRecord[]> {
    this.assertResilience(filter.teamId);
    return this.runWithCircuitBreaker(filter.teamId, async () => {
      const rows = await this.repository.listByTeam(filter);
      return rows.filter((row) => row.teamId === filter.teamId);
    });
  }

  async createCursor(
    input: CreateMobileSyncCursorInput,
    actorUserId: string,
  ): Promise<CreateCursorResult> {
    this.assertResilience(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findByTeamAndIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        const existingSla = evaluatePwaSyncHealth({
          requestedStatus: existing.status,
          pendingMutations: existing.pendingMutations,
          lighthouseScore: existing.lighthouseScore,
        });
        return {
          record: existing,
          idempotentReplay: true,
          sla: existingSla,
          event: buildCloudEvent(
            "cursor.created",
            existing,
            actorUserId,
            existingSla.slaCompliant,
          ),
        };
      }

      const sla = evaluatePwaSyncHealth({
        requestedStatus: input.status,
        pendingMutations: input.pendingMutations,
        lighthouseScore: input.lighthouseScore,
      });

      const signingSecret = this.signingSecretResolver();
      const auditChecksum = computeCursorAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          deviceId: input.deviceId,
          cursorToken: input.cursorToken,
          pendingMutations: input.pendingMutations,
          pushSubscribed: input.pushSubscribed,
          lighthouseScore: input.lighthouseScore,
          status: sla.reconciledStatus,
          version: 1,
          payloadJson: input.payloadJson,
        },
        signingSecret,
      );

      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        deviceId: input.deviceId,
        cursorToken: input.cursorToken,
        pendingMutations: input.pendingMutations,
        pushSubscribed: input.pushSubscribed,
        lighthouseScore: input.lighthouseScore,
        status: sla.reconciledStatus,
        version: 1,
        auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record: created,
        idempotentReplay: false,
        sla,
        event: buildCloudEvent(
          "cursor.created",
          created,
          actorUserId,
          sla.slaCompliant,
        ),
      };
    });
  }

  async updateCursor(
    input: UpdateMobileSyncCursorInput,
    actorUserId: string,
  ): Promise<UpdateCursorResult> {
    this.assertResilience(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findById(input.id);
      if (!existing) {
        throw new PwaSyncError(
          404,
          "CURSOR_NOT_FOUND",
          `Sync cursor "${input.id}" was not found.`,
        );
      }
      if (existing.teamId !== input.teamId) {
        throw new PwaSyncError(
          403,
          "TENANT_ISOLATION_VIOLATION",
          "Forbidden: cursor belongs to a different team.",
        );
      }
      if (existing.version !== input.expectedVersion) {
        throw new PwaSyncError(
          409,
          "VERSION_CONFLICT",
          `Optimistic locking conflict: expected version ${input.expectedVersion}, found ${existing.version}.`,
          {
            expectedVersion: input.expectedVersion,
            currentVersion: existing.version,
          },
        );
      }

      const nextCursorToken = input.cursorToken ?? existing.cursorToken;
      const nextPendingMutations =
        input.pendingMutations ?? existing.pendingMutations;
      const nextPushSubscribed =
        input.pushSubscribed ?? existing.pushSubscribed;
      const nextLighthouseScore =
        input.lighthouseScore ?? existing.lighthouseScore;
      const nextPayloadJson = input.payloadJson ?? existing.payloadJson;

      const sla = evaluatePwaSyncHealth({
        requestedStatus: input.status ?? existing.status,
        pendingMutations: nextPendingMutations,
        lighthouseScore: nextLighthouseScore,
      });

      const nextVersion = existing.version + 1;
      const signingSecret = this.signingSecretResolver();
      const auditChecksum = computeCursorAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          deviceId: existing.deviceId,
          cursorToken: nextCursorToken,
          pendingMutations: nextPendingMutations,
          pushSubscribed: nextPushSubscribed,
          lighthouseScore: nextLighthouseScore,
          status: sla.reconciledStatus,
          version: nextVersion,
          payloadJson: nextPayloadJson,
        },
        signingSecret,
      );

      const updated = await this.repository.updateWithOptimisticLock({
        id: existing.id,
        teamId: existing.teamId,
        expectedVersion: input.expectedVersion,
        cursorToken: nextCursorToken,
        pendingMutations: nextPendingMutations,
        pushSubscribed: nextPushSubscribed,
        lighthouseScore: nextLighthouseScore,
        status: sla.reconciledStatus,
        nextVersion,
        auditChecksum,
        payloadJson: nextPayloadJson,
      });

      if (!updated) {
        throw new PwaSyncError(
          409,
          "VERSION_CONFLICT",
          `Optimistic locking conflict while updating cursor "${existing.id}".`,
        );
      }

      return {
        record: updated,
        sla,
        event: buildCloudEvent(
          "cursor.updated",
          updated,
          actorUserId,
          sla.slaCompliant,
        ),
      };
    });
  }

  async deleteCursor(
    id: string,
    teamId: string,
    actorUserId: string,
  ): Promise<DeleteCursorResult> {
    this.assertResilience(teamId);

    return this.runWithCircuitBreaker(teamId, async () => {
      const existing = await this.repository.findById(id);
      if (!existing) {
        throw new PwaSyncError(
          404,
          "CURSOR_NOT_FOUND",
          `Sync cursor "${id}" was not found.`,
        );
      }
      if (existing.teamId !== teamId) {
        throw new PwaSyncError(
          403,
          "TENANT_ISOLATION_VIOLATION",
          "Forbidden: cursor belongs to a different team.",
        );
      }

      const deleted = await this.repository.deleteByIdAndTeam(id, teamId);
      if (!deleted) {
        throw new PwaSyncError(
          404,
          "CURSOR_NOT_FOUND",
          `Sync cursor "${id}" could not be deleted.`,
        );
      }

      const sla = evaluatePwaSyncHealth({
        requestedStatus: existing.status,
        pendingMutations: existing.pendingMutations,
        lighthouseScore: existing.lighthouseScore,
      });

      return {
        deleted: true,
        id: existing.id,
        teamId: existing.teamId,
        event: buildCloudEvent(
          "cursor.deleted",
          existing,
          actorUserId,
          sla.slaCompliant,
        ),
      };
    });
  }
}
