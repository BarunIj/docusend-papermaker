import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import {
  canonicalizeDesktopSyncPayload,
  computeDesktopSyncChecksum,
} from "./crypto";
import {
  type DesktopSyncRepository,
  PrismaDesktopSyncRepository,
} from "./repository";
import {
  createDesktopSyncSchema,
  deleteDesktopSyncSchema,
  listDesktopSyncQuerySchema,
  updateDesktopSyncSchema,
} from "./schema";
import {
  DESKTOP_SYNC_EVENT_SOURCE,
  DESKTOP_SYNC_EVENT_TYPE,
  DESKTOP_SYNC_FEATURE_ID,
  DesktopSyncError,
  type CreateDesktopSyncInput,
  type DeleteDesktopSyncInput,
  type DeltaReconciliationResult,
  type DesktopDeltaOperation,
  type DesktopSyncDeleteResult,
  type DesktopSyncEventPayload,
  type DesktopSyncMutationResult,
  type DesktopSyncRecord,
  type DesktopSyncStatus,
  type ListDesktopSyncOptions,
  type UpdateDesktopSyncInput,
} from "./types";

/**
 * Deterministic delta sequence reconciliation supporting air-gapped offline queues.
 *
 * - Sorts operations deterministically by (seq, opId).
 * - Deduplicates repeated opIds with identical payloads.
 * - Detects conflicts when duplicate sequence numbers target different opIds/entities.
 * - In air-gapped mode, defers reconciliation by keeping pending ops queued with PENDING_RECONCILE.
 */
export function reconcileDeltaOperations(params: {
  currentSeq: number;
  pendingOps: DesktopDeltaOperation[];
  airGappedMode: boolean;
  requestedStatus?: DesktopSyncStatus;
}): DeltaReconciliationResult {
  const { currentSeq, pendingOps, airGappedMode, requestedStatus } = params;

  const sorted = [...pendingOps].sort(
    (a, b) => a.seq - b.seq || a.opId.localeCompare(b.opId),
  );

  // Detect conflicting operations sharing the same sequence number
  const bySeq = new Map<number, DesktopDeltaOperation>();
  for (const op of sorted) {
    const existing = bySeq.get(op.seq);
    if (
      existing &&
      (existing.opId !== op.opId ||
        existing.entityId !== op.entityId ||
        existing.type !== op.type ||
        existing.checksum !== op.checksum)
    ) {
      return {
        appliedOps: [],
        remainingPendingOps: sorted,
        nextLastSeq: currentSeq,
        hasConflict: true,
        conflictReason: `Sequence conflict detected at seq=${op.seq} between opId=${existing.opId} and opId=${op.opId}.`,
        status: "CONFLICT",
      };
    }
    bySeq.set(op.seq, op);
  }

  const deduped = Array.from(bySeq.values());

  // Air-gapped offline mode: retain all ops >= currentSeq (or pending) without advancing remote ack cursor
  if (airGappedMode) {
    const queuedOps = deduped.filter((op) => op.seq >= currentSeq);
    return {
      appliedOps: [],
      remainingPendingOps: queuedOps,
      nextLastSeq: currentSeq,
      hasConflict: false,
      conflictReason: null,
      status:
        requestedStatus === "DEGRADED" || requestedStatus === "CONFLICT"
          ? requestedStatus
          : queuedOps.length > 0
            ? "PENDING_RECONCILE"
            : (requestedStatus ?? "SYNCED"),
    };
  }

  // Online deterministic reconciliation: advance cursor contiguously from currentSeq + 1
  const appliedOps: DesktopDeltaOperation[] = [];
  const remainingPendingOps: DesktopDeltaOperation[] = [];
  let cursor = currentSeq;

  for (const op of deduped) {
    if (op.seq <= cursor) {
      // Already applied or older duplicate; ignore idempotently
      continue;
    }
    if (op.seq === cursor + 1) {
      appliedOps.push(op);
      cursor = op.seq;
    } else {
      remainingPendingOps.push(op);
    }
  }

  let status: DesktopSyncStatus =
    remainingPendingOps.length > 0 ? "PENDING_RECONCILE" : "SYNCED";
  if (requestedStatus === "DEGRADED" || requestedStatus === "CONFLICT") {
    status = requestedStatus;
  } else if (
    requestedStatus === "PENDING_RECONCILE" &&
    remainingPendingOps.length > 0
  ) {
    status = "PENDING_RECONCILE";
  }

  return {
    appliedOps,
    remainingPendingOps,
    nextLastSeq: cursor,
    hasConflict: false,
    conflictReason: null,
    status,
  };
}

export interface DesktopSyncServiceOptions {
  repository?: DesktopSyncRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export class DesktopSyncService {
  private readonly repository: DesktopSyncRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: DesktopSyncServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaDesktopSyncRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private assertRateLimit(teamId: string): void {
    const token = this.rateLimiter.consume(teamId, 1);
    if (!token.allowed) {
      throw new DesktopSyncError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team ${teamId}. Retry after ${token.retryAfterSec}s.`,
        { retryAfterSec: token.retryAfterSec },
      );
    }
  }

  private assertCircuitClosed(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId)) {
      throw new DesktopSyncError(
        503,
        "CIRCUIT_OPEN",
        `Desktop sync temporarily degraded for team ${teamId}: circuit breaker open.`,
      );
    }
  }

  private async runProtected<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.assertRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (err) {
      if (err instanceof DesktopSyncError && err.httpStatus < 500) {
        throw err;
      }
      this.circuitBreaker.recordFailure(teamId);
      throw err;
    }
  }

  private buildEvent(
    action: "CREATE" | "UPDATE" | "DELETE",
    record: DesktopSyncRecord,
    actorUserId: string,
  ) {
    return createCloudEvent<DesktopSyncEventPayload>({
      type: DESKTOP_SYNC_EVENT_TYPE,
      source: DESKTOP_SYNC_EVENT_SOURCE,
      subject: `${record.teamId}/${record.deviceId}/${record.id}`,
      data: {
        featureId: DESKTOP_SYNC_FEATURE_ID,
        action,
        recordId: record.id,
        teamId: record.teamId,
        deviceId: record.deviceId,
        lastSeq: record.lastSeq,
        airGappedMode: record.airGappedMode,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
        actorUserId,
      },
    });
  }

  async listStates(
    input: ListDesktopSyncOptions,
    actorTeamId: string,
  ): Promise<DesktopSyncRecord[]> {
    const parsed = listDesktopSyncQuerySchema.safeParse(input);
    if (!parsed.success) {
      throw new DesktopSyncError(
        400,
        "VALIDATION_ERROR",
        "Invalid list query parameters.",
        { issues: parsed.error.issues },
      );
    }
    if (parsed.data.teamId !== actorTeamId) {
      throw new DesktopSyncError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cross-tenant access denied.",
      );
    }

    return this.runProtected(parsed.data.teamId, () =>
      this.repository.listByTeam(parsed.data),
    );
  }

  async createState(
    input: CreateDesktopSyncInput,
    actorUserId: string,
    actorTeamId: string,
  ): Promise<DesktopSyncMutationResult> {
    const parsed = createDesktopSyncSchema.safeParse(input);
    if (!parsed.success) {
      throw new DesktopSyncError(
        400,
        "VALIDATION_ERROR",
        "Invalid create desktop sync payload.",
        { issues: parsed.error.issues },
      );
    }
    if (parsed.data.teamId !== actorTeamId) {
      throw new DesktopSyncError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cross-tenant write denied.",
      );
    }

    return this.runProtected(parsed.data.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        parsed.data.teamId,
        parsed.data.idempotencyKey,
      );
      if (existing) {
        return {
          record: existing,
          event: this.buildEvent("CREATE", existing, actorUserId),
          deduplicated: true,
        };
      }

      const reconciliation = reconcileDeltaOperations({
        currentSeq: parsed.data.lastSeq,
        pendingOps: parsed.data.pendingOps,
        airGappedMode: parsed.data.airGappedMode,
        requestedStatus: parsed.data.status,
      });

      const canonical = canonicalizeDesktopSyncPayload({
        teamId: parsed.data.teamId,
        idempotencyKey: parsed.data.idempotencyKey,
        deviceId: parsed.data.deviceId,
        lastSeq: reconciliation.nextLastSeq,
        pendingOps: reconciliation.remainingPendingOps,
        airGappedMode: parsed.data.airGappedMode,
        status: reconciliation.status,
        version: 1,
        payloadJson: parsed.data.payload,
      });
      const auditChecksum = computeDesktopSyncChecksum(
        canonical,
        this.signingSecret,
      );

      const record = await this.repository.create({
        teamId: parsed.data.teamId,
        idempotencyKey: parsed.data.idempotencyKey,
        deviceId: parsed.data.deviceId,
        lastSeq: reconciliation.nextLastSeq,
        pendingOpsJson: reconciliation.remainingPendingOps,
        airGappedMode: parsed.data.airGappedMode,
        status: reconciliation.status,
        version: 1,
        auditChecksum,
        payloadJson: parsed.data.payload,
        createdByUserId: actorUserId,
      });

      return {
        record,
        event: this.buildEvent("CREATE", record, actorUserId),
        deduplicated: false,
        reconciliation,
      };
    });
  }

  async updateState(
    input: UpdateDesktopSyncInput,
    actorUserId: string,
    actorTeamId: string,
  ): Promise<DesktopSyncMutationResult> {
    const parsed = updateDesktopSyncSchema.safeParse(input);
    if (!parsed.success) {
      throw new DesktopSyncError(
        400,
        "VALIDATION_ERROR",
        "Invalid update desktop sync payload.",
        { issues: parsed.error.issues },
      );
    }
    if (parsed.data.teamId !== actorTeamId) {
      throw new DesktopSyncError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cross-tenant update denied.",
      );
    }

    return this.runProtected(parsed.data.teamId, async () => {
      const existing = await this.repository.findById(
        parsed.data.teamId,
        parsed.data.id,
      );
      if (!existing) {
        throw new DesktopSyncError(
          404,
          "NOT_FOUND",
          `Desktop sync state "${parsed.data.id}" not found.`,
        );
      }
      if (existing.version !== parsed.data.expectedVersion) {
        throw new DesktopSyncError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${parsed.data.expectedVersion}, actual ${existing.version}.`,
          {
            expectedVersion: parsed.data.expectedVersion,
            actualVersion: existing.version,
          },
        );
      }

      const nextAirGappedMode =
        parsed.data.airGappedMode ?? existing.airGappedMode;
      const baseSeq = parsed.data.lastSeq ?? existing.lastSeq;
      const nextOps = parsed.data.pendingOps ?? existing.pendingOpsJson;
      const nextPayload = parsed.data.payload ?? existing.payloadJson;

      const reconciliation = reconcileDeltaOperations({
        currentSeq: baseSeq,
        pendingOps: nextOps,
        airGappedMode: nextAirGappedMode,
        requestedStatus: parsed.data.status,
      });

      const nextVersion = existing.version + 1;
      const canonical = canonicalizeDesktopSyncPayload({
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        deviceId: existing.deviceId,
        lastSeq: reconciliation.nextLastSeq,
        pendingOps: reconciliation.remainingPendingOps,
        airGappedMode: nextAirGappedMode,
        status: parsed.data.status ?? reconciliation.status,
        version: nextVersion,
        payloadJson: nextPayload,
      });
      const auditChecksum = computeDesktopSyncChecksum(
        canonical,
        this.signingSecret,
      );

      const updated = await this.repository.updateWithVersion(
        existing.teamId,
        existing.id,
        parsed.data.expectedVersion,
        {
          lastSeq: reconciliation.nextLastSeq,
          pendingOpsJson: reconciliation.remainingPendingOps,
          airGappedMode: nextAirGappedMode,
          status: parsed.data.status ?? reconciliation.status,
          version: nextVersion,
          auditChecksum,
          payloadJson: nextPayload,
        },
      );

      if (!updated) {
        throw new DesktopSyncError(
          409,
          "VERSION_CONFLICT",
          "Concurrent modification detected during update.",
        );
      }

      return {
        record: updated,
        event: this.buildEvent("UPDATE", updated, actorUserId),
        deduplicated: false,
        reconciliation,
      };
    });
  }

  async deleteState(
    input: DeleteDesktopSyncInput,
    actorUserId: string,
    actorTeamId: string,
  ): Promise<DesktopSyncDeleteResult> {
    const parsed = deleteDesktopSyncSchema.safeParse(input);
    if (!parsed.success) {
      throw new DesktopSyncError(
        400,
        "VALIDATION_ERROR",
        "Invalid delete desktop sync payload.",
        { issues: parsed.error.issues },
      );
    }
    if (parsed.data.teamId !== actorTeamId) {
      throw new DesktopSyncError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cross-tenant delete denied.",
      );
    }

    return this.runProtected(parsed.data.teamId, async () => {
      const deleted = await this.repository.deleteById(
        parsed.data.teamId,
        parsed.data.id,
      );
      if (!deleted) {
        throw new DesktopSyncError(
          404,
          "NOT_FOUND",
          `Desktop sync state "${parsed.data.id}" not found.`,
        );
      }
      return {
        deletedId: deleted.id,
        teamId: deleted.teamId,
        event: this.buildEvent("DELETE", deleted, actorUserId),
      };
    });
  }
}

export const defaultDesktopSyncService = new DesktopSyncService();
