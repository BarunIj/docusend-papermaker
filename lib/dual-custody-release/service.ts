import {
  type CloudEventEnvelope,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import { computeDualCustodyAuditChecksum } from "./crypto";
import {
  type DualCustodyReleaseRepository,
  PrismaDualCustodyReleaseRepository,
} from "./repository";
import {
  type CreateDualCustodyReleaseInput,
  DUAL_CUSTODY_RELEASE_EVENT_SOURCE,
  DUAL_CUSTODY_RELEASE_EVENT_TYPE,
  DUAL_CUSTODY_RELEASE_FEATURE_ID,
  type DeleteDualCustodyReleaseInput,
  type DualCustodyApprovalEntry,
  type DualCustodyReleaseRecord,
  type DualCustodyReleaseStatus,
  type ListDualCustodyReleaseInput,
  type UpdateDualCustodyReleaseInput,
} from "./types";

export class DualCustodyServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    options?: { retryAfterSec?: number },
  ) {
    super(message);
    this.name = "DualCustodyServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = options?.retryAfterSec;
  }
}

export interface DualCustodyEventData {
  featureId: typeof DUAL_CUSTODY_RELEASE_FEATURE_ID;
  action: "CREATED" | "UPDATED" | "DELETED";
  id: string;
  teamId: string;
  folderId: string;
  status: DualCustodyReleaseStatus;
  version: number;
  requiredQuorum: number;
  distinctValidApproverCount: number;
  auditChecksum: string;
  actorUserId: string;
  deduplicated?: boolean;
}

export interface DualCustodyMutationResult {
  record: DualCustodyReleaseRecord;
  deduplicated: boolean;
  event: CloudEventEnvelope<DualCustodyEventData>;
}

export interface DualCustodyDeleteResult {
  deleted: true;
  id: string;
  teamId: string;
  event: CloudEventEnvelope<DualCustodyEventData>;
}

export interface DualCustodyServiceOptions {
  repository?: DualCustodyReleaseRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => Date;
}

/**
 * Deduplicates approvals by approverUserId (keeping the latest decision per user)
 * and excludes self-approvals by createdByUserId.
 */
export function getDistinctValidApprovers(
  approvals: DualCustodyApprovalEntry[],
  createdByUserId: string,
): string[] {
  const latestByUser = new Map<string, DualCustodyApprovalEntry>();
  for (const entry of approvals) {
    const approverId = entry.approverUserId.trim();
    if (!approverId || approverId === createdByUserId) {
      continue;
    }
    latestByUser.set(approverId, entry);
  }
  const valid: string[] = [];
  for (const [approverId, entry] of latestByUser.entries()) {
    if (entry.decision === "APPROVE") {
      valid.push(approverId);
    }
  }
  return valid;
}

function deduplicateApprovals(
  approvals: DualCustodyApprovalEntry[],
  createdByUserId: string,
): DualCustodyApprovalEntry[] {
  const byUser = new Map<string, DualCustodyApprovalEntry>();
  for (const entry of approvals) {
    const approverId = entry.approverUserId.trim();
    if (!approverId || approverId === createdByUserId) {
      continue;
    }
    byUser.set(approverId, { ...entry, approverUserId: approverId });
  }
  return Array.from(byUser.values());
}

export class DualCustodyReleaseService {
  private readonly repository: DualCustodyReleaseRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => Date;

  constructor(options: DualCustodyServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaDualCustodyReleaseRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.now = options.now ?? (() => new Date());
  }

  private assertTenantIsolation(
    actorTeamId: string,
    targetTeamId: string,
  ): void {
    if (actorTeamId !== targetTeamId) {
      throw new DualCustodyServiceError(
        403,
        "TENANT_MISMATCH",
        "Forbidden: cross-tenant access is not allowed.",
      );
    }
  }

  private enforceResilienceGuards(teamId: string): void {
    const nowMs = this.now().getTime();
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new DualCustodyServiceError(
        503,
        "CIRCUIT_OPEN",
        "Service temporarily unavailable: circuit breaker is open for this tenant.",
        { retryAfterSec: 15 },
      );
    }
    const rate = this.rateLimiter.consume(teamId, 1, nowMs);
    if (!rate.allowed) {
      throw new DualCustodyServiceError(
        429,
        "RATE_LIMITED",
        "Too many requests for this tenant.",
        { retryAfterSec: rate.retryAfterSec },
      );
    }
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const nowMs = this.now().getTime();
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof DualCustodyServiceError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, nowMs);
      throw error;
    }
  }

  private buildEvent(params: {
    action: "CREATED" | "UPDATED" | "DELETED";
    record: DualCustodyReleaseRecord;
    actorUserId: string;
    deduplicated?: boolean;
  }): CloudEventEnvelope<DualCustodyEventData> {
    const distinctValidApprovers = getDistinctValidApprovers(
      params.record.approvalsJson,
      params.record.createdByUserId,
    );
    return createCloudEvent<DualCustodyEventData>({
      type: DUAL_CUSTODY_RELEASE_EVENT_TYPE,
      source: DUAL_CUSTODY_RELEASE_EVENT_SOURCE,
      subject: `${params.record.teamId}/${params.record.id}`,
      data: {
        featureId: DUAL_CUSTODY_RELEASE_FEATURE_ID,
        action: params.action,
        id: params.record.id,
        teamId: params.record.teamId,
        folderId: params.record.folderId,
        status: params.record.status,
        version: params.record.version,
        requiredQuorum: params.record.requiredQuorum,
        distinctValidApproverCount: distinctValidApprovers.length,
        auditChecksum: params.record.auditChecksum,
        actorUserId: params.actorUserId,
        ...(params.deduplicated ? { deduplicated: true } : {}),
      },
    });
  }

  async list(
    input: ListDualCustodyReleaseInput,
    actorTeamId: string,
  ): Promise<DualCustodyReleaseRecord[]> {
    this.assertTenantIsolation(actorTeamId, input.teamId);
    this.enforceResilienceGuards(input.teamId);
    return this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.list({
        teamId: input.teamId,
        folderId: input.folderId,
        status: input.status,
        limit: input.limit ?? 50,
      }),
    );
  }

  async create(
    input: CreateDualCustodyReleaseInput,
    actor: { userId: string; teamId: string },
  ): Promise<DualCustodyMutationResult> {
    this.assertTenantIsolation(actor.teamId, input.teamId);
    this.enforceResilienceGuards(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        return {
          record: existing,
          deduplicated: true,
          event: this.buildEvent({
            action: "CREATED",
            record: existing,
            actorUserId: actor.userId,
            deduplicated: true,
          }),
        };
      }

      const requiredQuorum = input.requiredQuorum ?? 2;
      const approvalsJson: DualCustodyApprovalEntry[] = [];
      const status: DualCustodyReleaseStatus = "PENDING";
      const version = 1;
      const payloadJson = input.payloadJson ?? {};
      const auditChecksum = computeDualCustodyAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          folderId: input.folderId,
          requiredQuorum,
          approvalsJson,
          status,
          version,
          payloadJson,
          createdByUserId: actor.userId,
        },
        this.signingSecret,
      );

      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        folderId: input.folderId,
        requiredQuorum,
        approvalsJson,
        status,
        version,
        auditChecksum,
        payloadJson,
        createdByUserId: actor.userId,
      });

      return {
        record: created,
        deduplicated: false,
        event: this.buildEvent({
          action: "CREATED",
          record: created,
          actorUserId: actor.userId,
        }),
      };
    });
  }

  async update(
    input: UpdateDualCustodyReleaseInput,
    actor: { userId: string; teamId: string },
  ): Promise<DualCustodyMutationResult> {
    this.assertTenantIsolation(actor.teamId, input.teamId);
    this.enforceResilienceGuards(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findById(input.id, input.teamId);
      if (!existing) {
        throw new DualCustodyServiceError(
          404,
          "NOT_FOUND",
          "Dual-custody release record not found.",
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new DualCustodyServiceError(
          409,
          "VERSION_CONFLICT",
          `Version conflict: expected ${input.expectedVersion}, found ${existing.version}.`,
        );
      }

      let nextApprovals = deduplicateApprovals(
        existing.approvalsJson,
        existing.createdByUserId,
      );

      if (input.decision !== undefined) {
        if (actor.userId === existing.createdByUserId) {
          throw new DualCustodyServiceError(
            403,
            "SELF_APPROVAL_FORBIDDEN",
            "Segregation of duties violation: creator cannot approve or decide on their own release request.",
          );
        }

        const entry: DualCustodyApprovalEntry = {
          approverUserId: actor.userId,
          decision: input.decision,
          decidedAt: this.now().toISOString(),
          ...(input.note !== undefined ? { note: input.note } : {}),
        };
        nextApprovals = deduplicateApprovals(
          [...nextApprovals, entry],
          existing.createdByUserId,
        );
      }

      const distinctValidApprovers = getDistinctValidApprovers(
        nextApprovals,
        existing.createdByUserId,
      );
      const hasRejection = nextApprovals.some((a) => a.decision === "REJECT");

      let nextStatus: DualCustodyReleaseStatus = existing.status;
      if (input.status !== undefined) {
        if (
          input.status === "RELEASED" &&
          distinctValidApprovers.length < existing.requiredQuorum
        ) {
          throw new DualCustodyServiceError(
            409,
            "QUORUM_NOT_MET",
            `Cannot release: ${distinctValidApprovers.length}/${existing.requiredQuorum} distinct valid approvals recorded.`,
          );
        }
        nextStatus = input.status;
      } else if (input.decision === "REJECT" || hasRejection) {
        nextStatus = "REJECTED";
      } else if (
        input.decision === "APPROVE" &&
        distinctValidApprovers.length >= existing.requiredQuorum
      ) {
        nextStatus = "RELEASED";
      }

      const nextVersion = existing.version + 1;
      const nextPayload = input.payloadJson ?? existing.payloadJson;
      const auditChecksum = computeDualCustodyAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          folderId: existing.folderId,
          requiredQuorum: existing.requiredQuorum,
          approvalsJson: nextApprovals,
          status: nextStatus,
          version: nextVersion,
          payloadJson: nextPayload,
          createdByUserId: existing.createdByUserId,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateWithVersion({
        id: existing.id,
        teamId: existing.teamId,
        expectedVersion: input.expectedVersion,
        approvalsJson: nextApprovals,
        status: nextStatus,
        version: nextVersion,
        auditChecksum,
        payloadJson: nextPayload,
      });

      if (!updated) {
        throw new DualCustodyServiceError(
          409,
          "VERSION_CONFLICT",
          "Concurrent modification detected; please reload and retry.",
        );
      }

      return {
        record: updated,
        deduplicated: false,
        event: this.buildEvent({
          action: "UPDATED",
          record: updated,
          actorUserId: actor.userId,
        }),
      };
    });
  }

  async delete(
    input: DeleteDualCustodyReleaseInput,
    actor: { userId: string; teamId: string },
  ): Promise<DualCustodyDeleteResult> {
    this.assertTenantIsolation(actor.teamId, input.teamId);
    this.enforceResilienceGuards(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findById(input.id, input.teamId);
      if (!existing) {
        throw new DualCustodyServiceError(
          404,
          "NOT_FOUND",
          "Dual-custody release record not found.",
        );
      }
      const deleted = await this.repository.delete(input.id, input.teamId);
      if (!deleted) {
        throw new DualCustodyServiceError(
          404,
          "NOT_FOUND",
          "Dual-custody release record not found.",
        );
      }
      return {
        deleted: true,
        id: existing.id,
        teamId: existing.teamId,
        event: this.buildEvent({
          action: "DELETED",
          record: existing,
          actorUserId: actor.userId,
        }),
      };
    });
  }
}
