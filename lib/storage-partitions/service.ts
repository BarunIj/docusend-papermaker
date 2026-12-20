import {
  createCloudEvent,
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import {
  computePartitionAuditChecksum,
  isValidSha256Hex,
  resolveStoragePartitionsSecret,
  verifyBackupChecksumSha256,
} from "./crypto";
import {
  PrismaStoragePartitionsRepository,
  type StoragePartitionsRepository,
} from "./repository";
import {
  STORAGE_PARTITIONS_EVENT_SOURCE,
  STORAGE_PARTITIONS_EVENT_TYPE,
  STORAGE_PARTITIONS_FEATURE_ID,
  StoragePartitionError,
  type CreateStoragePartitionInput,
  type CreateStoragePartitionResult,
  type DeleteStoragePartitionInput,
  type DeleteStoragePartitionResult,
  type ListStoragePartitionsQuery,
  type ListStoragePartitionsResult,
  type StoragePartitionActor,
  type StoragePartitionCloudEvent,
  type StoragePartitionEventData,
  type StoragePartitionRecord,
  type UpdateStoragePartitionInput,
  type UpdateStoragePartitionResult,
} from "./types";

export interface StoragePartitionsServiceOptions {
  repository?: StoragePartitionsRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  resolveSecret?: () => string;
  now?: () => number;
}

export function buildStoragePartitionCloudEvent(
  data: StoragePartitionEventData,
): StoragePartitionCloudEvent {
  return createCloudEvent<StoragePartitionEventData>({
    type: STORAGE_PARTITIONS_EVENT_TYPE,
    source: STORAGE_PARTITIONS_EVENT_SOURCE,
    subject: `teams/${data.teamId}/storage-partitions/${data.partitionId}`,
    data,
  });
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  return (error as { code?: unknown }).code === "P2002";
}

function extractRawBackupPayload(
  payloadJson: Record<string, unknown>,
): string | null {
  if (typeof payloadJson.backupManifest === "string") {
    return payloadJson.backupManifest;
  }
  if (typeof payloadJson.backupPayload === "string") {
    return payloadJson.backupPayload;
  }
  return null;
}

export class StoragePartitionsService {
  private readonly repository: StoragePartitionsRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly resolveSecret: () => string;
  private readonly now: () => number;

  constructor(options: StoragePartitionsServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaStoragePartitionsRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.resolveSecret =
      options.resolveSecret ?? (() => resolveStoragePartitionsSecret());
    this.now = options.now ?? (() => Date.now());
  }

  private enforceTenantIsolation(
    actor: StoragePartitionActor,
    requestedTeamId: string,
  ): void {
    if (!actor.teamId || actor.teamId !== requestedTeamId) {
      throw new StoragePartitionError(
        403,
        "CROSS_TENANT_ACCESS",
        "Forbidden: actor teamId does not match the requested tenant scope.",
      );
    }
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new StoragePartitionError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}. Retry after ${decision.retryAfterSec}s.`,
        { retryAfterSec: decision.retryAfterSec },
      );
    }
  }

  private async executeWithCircuitBreaker<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const nowMs = this.now();
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new StoragePartitionError(
        503,
        "CIRCUIT_OPEN",
        "Storage partition catalog backend is temporarily degraded (circuit breaker open).",
      );
    }

    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (
        error instanceof StoragePartitionError ||
        error instanceof EnvConfigError
      ) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw new StoragePartitionError(
        503,
        "STORAGE_BACKEND_ERROR",
        error instanceof Error
          ? `Storage partition backend failure: ${error.message}`
          : "Storage partition backend failure.",
      );
    }
  }

  private assertValidBackupChecksum(
    backupChecksum: string,
    payloadJson: Record<string, unknown>,
  ): string {
    const normalized = backupChecksum.trim().toLowerCase();
    if (!isValidSha256Hex(normalized)) {
      throw new StoragePartitionError(
        400,
        "INVALID_BACKUP_CHECKSUM",
        "backupChecksum must be a valid 64-character SHA-256 hex digest.",
      );
    }

    const rawBackupPayload = extractRawBackupPayload(payloadJson);
    if (
      rawBackupPayload !== null &&
      !verifyBackupChecksumSha256(rawBackupPayload, normalized)
    ) {
      throw new StoragePartitionError(
        400,
        "INVALID_BACKUP_CHECKSUM",
        "backupChecksum does not match the SHA-256 digest of the supplied backup payload.",
      );
    }

    return normalized;
  }

  public verifyPartitionBackup(
    record: StoragePartitionRecord,
    rawPayload: string | Uint8Array,
  ): boolean {
    return verifyBackupChecksumSha256(rawPayload, record.backupChecksum);
  }

  public async listPartitions(
    actor: StoragePartitionActor,
    query: ListStoragePartitionsQuery,
  ): Promise<ListStoragePartitionsResult> {
    this.enforceTenantIsolation(actor, query.teamId);
    this.enforceRateLimit(actor.teamId);

    const items = await this.executeWithCircuitBreaker(actor.teamId, () =>
      this.repository.list({
        ...query,
        teamId: actor.teamId,
      }),
    );

    return {
      featureId: STORAGE_PARTITIONS_FEATURE_ID,
      items,
      total: items.length,
    };
  }

  public async createPartition(
    actor: StoragePartitionActor,
    input: CreateStoragePartitionInput,
  ): Promise<CreateStoragePartitionResult> {
    this.enforceTenantIsolation(actor, input.teamId);
    this.enforceRateLimit(actor.teamId);

    const normalizedBackupChecksum = this.assertValidBackupChecksum(
      input.backupChecksum,
      input.payloadJson,
    );

    return this.executeWithCircuitBreaker(actor.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        actor.teamId,
        input.idempotencyKey,
      );

      if (existing) {
        const matches =
          existing.partitionKey === input.partitionKey &&
          existing.rangeStart === input.rangeStart &&
          existing.rangeEnd === input.rangeEnd &&
          existing.backupChecksum.toLowerCase() === normalizedBackupChecksum;

        if (!matches) {
          throw new StoragePartitionError(
            409,
            "IDEMPOTENCY_CONFLICT",
            "idempotencyKey was already used with a different partition definition.",
          );
        }

        const event = buildStoragePartitionCloudEvent({
          featureId: STORAGE_PARTITIONS_FEATURE_ID,
          action: "deduplicated",
          teamId: existing.teamId,
          partitionId: existing.id,
          partitionKey: existing.partitionKey,
          storageTier: existing.storageTier,
          status: existing.status,
          version: existing.version,
          backupChecksum: existing.backupChecksum,
          auditChecksum: existing.auditChecksum,
          actorUserId: actor.userId,
        });

        return {
          featureId: STORAGE_PARTITIONS_FEATURE_ID,
          record: existing,
          deduplicated: true,
          event,
        };
      }

      const secret = this.resolveSecret();
      const auditChecksum = computePartitionAuditChecksum(
        {
          teamId: actor.teamId,
          idempotencyKey: input.idempotencyKey,
          partitionKey: input.partitionKey,
          storageTier: input.storageTier,
          rangeStart: input.rangeStart,
          rangeEnd: input.rangeEnd,
          rowCount: input.rowCount,
          sizeBytes: input.sizeBytes,
          backupChecksum: normalizedBackupChecksum,
          status: input.status,
          version: 1,
          payloadJson: input.payloadJson,
        },
        secret,
      );

      let created: StoragePartitionRecord;
      try {
        created = await this.repository.create({
          teamId: actor.teamId,
          idempotencyKey: input.idempotencyKey,
          partitionKey: input.partitionKey,
          storageTier: input.storageTier,
          rangeStart: input.rangeStart,
          rangeEnd: input.rangeEnd,
          rowCount: input.rowCount,
          sizeBytes: input.sizeBytes,
          backupChecksum: normalizedBackupChecksum,
          status: input.status,
          version: 1,
          auditChecksum,
          payloadJson: input.payloadJson,
          createdByUserId: actor.userId,
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          const raced = await this.repository.findByIdempotencyKey(
            actor.teamId,
            input.idempotencyKey,
          );
          if (raced) {
            const event = buildStoragePartitionCloudEvent({
              featureId: STORAGE_PARTITIONS_FEATURE_ID,
              action: "deduplicated",
              teamId: raced.teamId,
              partitionId: raced.id,
              partitionKey: raced.partitionKey,
              storageTier: raced.storageTier,
              status: raced.status,
              version: raced.version,
              backupChecksum: raced.backupChecksum,
              auditChecksum: raced.auditChecksum,
              actorUserId: actor.userId,
            });
            return {
              featureId: STORAGE_PARTITIONS_FEATURE_ID,
              record: raced,
              deduplicated: true,
              event,
            };
          }
        }
        throw err;
      }

      const event = buildStoragePartitionCloudEvent({
        featureId: STORAGE_PARTITIONS_FEATURE_ID,
        action: "created",
        teamId: created.teamId,
        partitionId: created.id,
        partitionKey: created.partitionKey,
        storageTier: created.storageTier,
        status: created.status,
        version: created.version,
        backupChecksum: created.backupChecksum,
        auditChecksum: created.auditChecksum,
        actorUserId: actor.userId,
      });

      return {
        featureId: STORAGE_PARTITIONS_FEATURE_ID,
        record: created,
        deduplicated: false,
        event,
      };
    });
  }

  public async updatePartition(
    actor: StoragePartitionActor,
    input: UpdateStoragePartitionInput,
  ): Promise<UpdateStoragePartitionResult> {
    this.enforceTenantIsolation(actor, input.teamId);
    this.enforceRateLimit(actor.teamId);

    return this.executeWithCircuitBreaker(actor.teamId, async () => {
      const existing = await this.repository.findById(actor.teamId, input.id);
      if (!existing) {
        throw new StoragePartitionError(
          404,
          "PARTITION_NOT_FOUND",
          `Storage partition ${input.id} was not found for team ${actor.teamId}.`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new StoragePartitionError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Version conflict: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
          {
            expectedVersion: input.expectedVersion,
            currentVersion: existing.version,
          },
        );
      }

      const nextPayloadJson = input.payloadJson ?? existing.payloadJson;
      const nextBackupChecksum = this.assertValidBackupChecksum(
        input.backupChecksum ?? existing.backupChecksum,
        nextPayloadJson,
      );
      const nextStorageTier = input.storageTier ?? existing.storageTier;
      const nextRowCount = input.rowCount ?? existing.rowCount;
      const nextSizeBytes = input.sizeBytes ?? existing.sizeBytes;
      const nextStatus = input.status ?? existing.status;
      const nextVersion = existing.version + 1;

      const secret = this.resolveSecret();
      const nextAuditChecksum = computePartitionAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          partitionKey: existing.partitionKey,
          storageTier: nextStorageTier,
          rangeStart: existing.rangeStart,
          rangeEnd: existing.rangeEnd,
          rowCount: nextRowCount,
          sizeBytes: nextSizeBytes,
          backupChecksum: nextBackupChecksum,
          status: nextStatus,
          version: nextVersion,
          payloadJson: nextPayloadJson,
        },
        secret,
      );

      const updated = await this.repository.updateWithOptimisticLock({
        teamId: actor.teamId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        storageTier: nextStorageTier,
        rowCount: nextRowCount,
        sizeBytes: nextSizeBytes,
        backupChecksum: nextBackupChecksum,
        status: nextStatus,
        auditChecksum: nextAuditChecksum,
        payloadJson: nextPayloadJson,
      });

      if (!updated) {
        throw new StoragePartitionError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          "Partition was modified concurrently. Refresh and retry with the latest version.",
        );
      }

      const event = buildStoragePartitionCloudEvent({
        featureId: STORAGE_PARTITIONS_FEATURE_ID,
        action: "updated",
        teamId: updated.teamId,
        partitionId: updated.id,
        partitionKey: updated.partitionKey,
        storageTier: updated.storageTier,
        status: updated.status,
        version: updated.version,
        backupChecksum: updated.backupChecksum,
        auditChecksum: updated.auditChecksum,
        actorUserId: actor.userId,
      });

      return {
        featureId: STORAGE_PARTITIONS_FEATURE_ID,
        record: updated,
        event,
      };
    });
  }

  public async deletePartition(
    actor: StoragePartitionActor,
    input: DeleteStoragePartitionInput,
  ): Promise<DeleteStoragePartitionResult> {
    this.enforceTenantIsolation(actor, input.teamId);
    this.enforceRateLimit(actor.teamId);

    return this.executeWithCircuitBreaker(actor.teamId, async () => {
      const existing = await this.repository.findById(actor.teamId, input.id);
      if (!existing) {
        throw new StoragePartitionError(
          404,
          "PARTITION_NOT_FOUND",
          `Storage partition ${input.id} was not found for team ${actor.teamId}.`,
        );
      }

      if (
        input.expectedVersion !== undefined &&
        existing.version !== input.expectedVersion
      ) {
        throw new StoragePartitionError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Version conflict: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
          {
            expectedVersion: input.expectedVersion,
            currentVersion: existing.version,
          },
        );
      }

      const deleted = await this.repository.delete(
        actor.teamId,
        input.id,
        input.expectedVersion,
      );

      if (!deleted) {
        throw new StoragePartitionError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          "Partition could not be deleted due to a concurrent update or deletion.",
        );
      }

      const event = buildStoragePartitionCloudEvent({
        featureId: STORAGE_PARTITIONS_FEATURE_ID,
        action: "deleted",
        teamId: existing.teamId,
        partitionId: existing.id,
        partitionKey: existing.partitionKey,
        storageTier: existing.storageTier,
        status: existing.status,
        version: existing.version,
        backupChecksum: existing.backupChecksum,
        auditChecksum: existing.auditChecksum,
        actorUserId: actor.userId,
      });

      return {
        featureId: STORAGE_PARTITIONS_FEATURE_ID,
        deleted: true,
        id: existing.id,
        teamId: existing.teamId,
        event,
      };
    });
  }
}

export function createStoragePartitionsService(
  options?: StoragePartitionsServiceOptions,
): StoragePartitionsService {
  return new StoragePartitionsService(options);
}
