import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import {
  computeAuditChecksum,
  computeEntryHash,
  computeMerkleRoot,
  resolveAuditSigningSecret,
  verifyHashChain,
} from "./crypto";
import {
  type HashChainedAuditRepository,
  PrismaHashChainedAuditRepository,
} from "./repository";
import {
  type AuditListResponse,
  type AuditMutationResponse,
  type CourtExportBundle,
  type CreateHashChainedAuditInput,
  type DeleteHashChainedAuditInput,
  GENESIS_PREVIOUS_HASH,
  HASH_CHAINED_AUDIT_EVENT_SOURCE,
  HASH_CHAINED_AUDIT_EVENT_TYPE,
  HASH_CHAINED_AUDIT_FEATURE_ID,
  type HashChainedAuditEntryRecord,
  HashChainedAuditError,
  type ListHashChainedAuditInput,
  type UpdateHashChainedAuditStatusInput,
} from "./types";

export interface HashChainedAuditServiceOptions {
  repository?: HashChainedAuditRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
}

export class HashChainedAuditService {
  private readonly repository: HashChainedAuditRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly explicitSecret?: string;
  private readonly now: () => number;

  constructor(options: HashChainedAuditServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaHashChainedAuditRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.explicitSecret = options.signingSecret;
    this.now = options.now ?? (() => Date.now());
  }

  private getSigningSecret(): string {
    return this.explicitSecret ?? resolveAuditSigningSecret();
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new HashChainedAuditError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team ${teamId}. Retry after ${decision.retryAfterSec}s.`,
        decision.retryAfterSec,
      );
    }
  }

  async listEntries(
    input: ListHashChainedAuditInput,
    options: { includeExportBundle?: boolean } = {},
  ): Promise<AuditListResponse> {
    this.enforceRateLimit(input.teamId);

    if (this.circuitBreaker.isOpen(input.teamId, this.now())) {
      return {
        featureId: HASH_CHAINED_AUDIT_FEATURE_ID,
        entries: [],
        verification: verifyHashChain([]),
        degraded: true,
      };
    }

    try {
      const entries = await this.repository.listByTeam(input);
      this.circuitBreaker.recordSuccess(input.teamId);

      // Verify chain across entries (grouped by dataroom if mixed, or single chain if filtered)
      const verification = verifyHashChain(entries);
      let exportBundle: CourtExportBundle | undefined;

      if (options.includeExportBundle) {
        const secret = this.getSigningSecret();
        const exportedAt = new Date(this.now()).toISOString();
        const bundleBody = {
          featureId: HASH_CHAINED_AUDIT_FEATURE_ID,
          teamId: input.teamId,
          dataroomId: input.dataroomId ?? null,
          exportedAt,
          entryCount: entries.length,
          merkleRoot: verification.computedMerkleRoot,
          verification,
          entries,
        };
        const bundleChecksum = computeAuditChecksum(
          bundleBody as unknown as Record<string, unknown>,
          secret,
        );
        exportBundle = {
          ...bundleBody,
          bundleChecksum,
        };
      }

      return {
        featureId: HASH_CHAINED_AUDIT_FEATURE_ID,
        entries,
        verification,
        degraded: false,
        ...(exportBundle ? { exportBundle } : {}),
      };
    } catch (error) {
      this.circuitBreaker.recordFailure(input.teamId, this.now());
      if (error instanceof HashChainedAuditError) {
        throw error;
      }
      throw new HashChainedAuditError(
        503,
        "AUDIT_STORE_UNAVAILABLE",
        "Audit trail store is temporarily unavailable.",
      );
    }
  }

  async createEntry(
    input: CreateHashChainedAuditInput,
  ): Promise<AuditMutationResponse<HashChainedAuditEntryRecord>> {
    this.enforceRateLimit(input.teamId);

    if (this.circuitBreaker.isOpen(input.teamId, this.now())) {
      throw new HashChainedAuditError(
        503,
        "CIRCUIT_OPEN",
        "Audit trail circuit breaker is open due to recent failures.",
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
          featureId: HASH_CHAINED_AUDIT_FEATURE_ID,
          data: existing,
          idempotentReplay: true,
          event: createCloudEvent({
            type: HASH_CHAINED_AUDIT_EVENT_TYPE,
            source: HASH_CHAINED_AUDIT_EVENT_SOURCE,
            subject: existing.id,
            data: {
              featureId: HASH_CHAINED_AUDIT_FEATURE_ID,
              action: "CREATE_IDEMPOTENT_REPLAY",
              teamId: existing.teamId,
              dataroomId: existing.dataroomId,
              entryHash: existing.entryHash,
              merkleRoot: existing.merkleRoot,
              status: existing.status,
              version: existing.version,
            },
          }),
        };
      }

      const priorEntries = await this.repository.listByDataroomChronological(
        input.teamId,
        input.dataroomId,
      );
      const previousHash =
        priorEntries.length > 0
          ? priorEntries[priorEntries.length - 1].entryHash
          : GENESIS_PREVIOUS_HASH;

      const entryHash = computeEntryHash({
        teamId: input.teamId,
        dataroomId: input.dataroomId,
        previousHash,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
      });

      const allHashes = [...priorEntries.map((e) => e.entryHash), entryHash];
      const merkleRoot = computeMerkleRoot(allHashes);
      const status = input.status ?? "ANCHORED";
      const secret = this.getSigningSecret();
      const auditChecksum = computeAuditChecksum(
        {
          teamId: input.teamId,
          dataroomId: input.dataroomId,
          previousHash,
          entryHash,
          merkleRoot,
          status,
          version: 1,
          payloadJson: input.payloadJson,
        },
        secret,
      );

      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        dataroomId: input.dataroomId,
        previousHash,
        entryHash,
        merkleRoot,
        status,
        version: 1,
        auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
      });

      this.circuitBreaker.recordSuccess(input.teamId);

      return {
        featureId: HASH_CHAINED_AUDIT_FEATURE_ID,
        data: created,
        idempotentReplay: false,
        event: createCloudEvent({
          type: HASH_CHAINED_AUDIT_EVENT_TYPE,
          source: HASH_CHAINED_AUDIT_EVENT_SOURCE,
          subject: created.id,
          data: {
            featureId: HASH_CHAINED_AUDIT_FEATURE_ID,
            action: "CREATE_ANCHORED",
            teamId: created.teamId,
            dataroomId: created.dataroomId,
            previousHash: created.previousHash,
            entryHash: created.entryHash,
            merkleRoot: created.merkleRoot,
            status: created.status,
            version: created.version,
          },
        }),
      };
    } catch (error) {
      this.circuitBreaker.recordFailure(input.teamId, this.now());
      if (error instanceof HashChainedAuditError) {
        throw error;
      }
      throw error;
    }
  }

  async updateEntryStatus(
    input: UpdateHashChainedAuditStatusInput,
  ): Promise<AuditMutationResponse<HashChainedAuditEntryRecord>> {
    this.enforceRateLimit(input.teamId);

    if (this.circuitBreaker.isOpen(input.teamId, this.now())) {
      throw new HashChainedAuditError(
        503,
        "CIRCUIT_OPEN",
        "Audit trail circuit breaker is open due to recent failures.",
      );
    }

    try {
      const existing = await this.repository.findById(input.id, input.teamId);
      if (!existing) {
        throw new HashChainedAuditError(
          404,
          "AUDIT_ENTRY_NOT_FOUND",
          `Audit entry ${input.id} not found for team ${input.teamId}.`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new HashChainedAuditError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
        );
      }

      const nextVersion = existing.version + 1;
      const secret = this.getSigningSecret();
      const nextChecksum = computeAuditChecksum(
        {
          teamId: existing.teamId,
          dataroomId: existing.dataroomId,
          previousHash: existing.previousHash,
          entryHash: existing.entryHash,
          merkleRoot: existing.merkleRoot,
          status: input.status,
          version: nextVersion,
          payloadJson: existing.payloadJson,
        },
        secret,
      );

      const updated = await this.repository.updateStatusOptimistic({
        id: existing.id,
        teamId: existing.teamId,
        expectedVersion: input.expectedVersion,
        status: input.status,
        auditChecksum: nextChecksum,
      });

      if (!updated) {
        throw new HashChainedAuditError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict while updating audit entry ${input.id}.`,
        );
      }

      this.circuitBreaker.recordSuccess(input.teamId);

      return {
        featureId: HASH_CHAINED_AUDIT_FEATURE_ID,
        data: updated,
        event: createCloudEvent({
          type: HASH_CHAINED_AUDIT_EVENT_TYPE,
          source: HASH_CHAINED_AUDIT_EVENT_SOURCE,
          subject: updated.id,
          data: {
            featureId: HASH_CHAINED_AUDIT_FEATURE_ID,
            action: "STATUS_UPDATED",
            actorUserId: input.actorUserId,
            teamId: updated.teamId,
            dataroomId: updated.dataroomId,
            previousStatus: existing.status,
            status: updated.status,
            version: updated.version,
          },
        }),
      };
    } catch (error) {
      if (
        error instanceof HashChainedAuditError &&
        (error.httpStatus === 404 || error.httpStatus === 409)
      ) {
        throw error;
      }
      this.circuitBreaker.recordFailure(input.teamId, this.now());
      throw error;
    }
  }

  async deleteEntry(
    input: DeleteHashChainedAuditInput,
  ): Promise<
    AuditMutationResponse<{ id: string; teamId: string; deleted: true }>
  > {
    this.enforceRateLimit(input.teamId);

    if (this.circuitBreaker.isOpen(input.teamId, this.now())) {
      throw new HashChainedAuditError(
        503,
        "CIRCUIT_OPEN",
        "Audit trail circuit breaker is open due to recent failures.",
      );
    }

    try {
      const deleted = await this.repository.deleteById(input.id, input.teamId);
      if (!deleted) {
        throw new HashChainedAuditError(
          404,
          "AUDIT_ENTRY_NOT_FOUND",
          `Audit entry ${input.id} not found for team ${input.teamId}.`,
        );
      }

      this.circuitBreaker.recordSuccess(input.teamId);

      return {
        featureId: HASH_CHAINED_AUDIT_FEATURE_ID,
        data: { id: input.id, teamId: input.teamId, deleted: true },
        event: createCloudEvent({
          type: HASH_CHAINED_AUDIT_EVENT_TYPE,
          source: HASH_CHAINED_AUDIT_EVENT_SOURCE,
          subject: input.id,
          data: {
            featureId: HASH_CHAINED_AUDIT_FEATURE_ID,
            action: "DELETED",
            teamId: input.teamId,
            id: input.id,
          },
        }),
      };
    } catch (error) {
      if (error instanceof HashChainedAuditError && error.httpStatus === 404) {
        throw error;
      }
      this.circuitBreaker.recordFailure(input.teamId, this.now());
      throw error;
    }
  }
}

export const defaultHashChainedAuditService = new HashChainedAuditService();
