import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const STORAGE_PARTITIONS_FEATURE_ID = "R35-F17" as const;

export const STORAGE_PARTITIONS_EVENT_TYPE =
  "com.signet.r35.postgres_object_store_partitioning_backup.v1" as const;

export const STORAGE_PARTITIONS_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/storage-partitions" as const;

export const STORAGE_PARTITION_STATUSES = [
  "ACTIVE",
  "ARCHIVED",
  "RESTORING",
  "DEGRADED",
] as const;

export type StoragePartitionStatus =
  (typeof STORAGE_PARTITION_STATUSES)[number];

export const STORAGE_PARTITION_TIERS = [
  "HOT",
  "WARM",
  "COLD",
  "ARCHIVE",
] as const;

export type StoragePartitionTier = (typeof STORAGE_PARTITION_TIERS)[number];

export interface StoragePartitionRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  partitionKey: string;
  storageTier: StoragePartitionTier;
  rangeStart: string;
  rangeEnd: string;
  rowCount: number;
  sizeBytes: number;
  backupChecksum: string;
  status: StoragePartitionStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoragePartitionActor {
  userId: string;
  teamId: string;
  role: "ADMIN" | "MANAGER" | "MEMBER";
}

export interface CreateStoragePartitionInput {
  teamId: string;
  idempotencyKey: string;
  partitionKey: string;
  storageTier: StoragePartitionTier;
  rangeStart: string;
  rangeEnd: string;
  rowCount: number;
  sizeBytes: number;
  backupChecksum: string;
  status: StoragePartitionStatus;
  payloadJson: Record<string, unknown>;
}

export interface UpdateStoragePartitionInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  storageTier?: StoragePartitionTier;
  rowCount?: number;
  sizeBytes?: number;
  backupChecksum?: string;
  status?: StoragePartitionStatus;
  payloadJson?: Record<string, unknown>;
}

export interface ListStoragePartitionsQuery {
  teamId: string;
  status?: StoragePartitionStatus;
  storageTier?: StoragePartitionTier;
  partitionKey?: string;
  limit: number;
}

export interface DeleteStoragePartitionInput {
  teamId: string;
  id: string;
  expectedVersion?: number;
}

export interface CreateStoragePartitionPersistenceInput {
  teamId: string;
  idempotencyKey: string;
  partitionKey: string;
  storageTier: StoragePartitionTier;
  rangeStart: string;
  rangeEnd: string;
  rowCount: number;
  sizeBytes: number;
  backupChecksum: string;
  status: StoragePartitionStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateStoragePartitionPersistenceInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  storageTier: StoragePartitionTier;
  rowCount: number;
  sizeBytes: number;
  backupChecksum: string;
  status: StoragePartitionStatus;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface StoragePartitionEventData {
  featureId: typeof STORAGE_PARTITIONS_FEATURE_ID;
  action: "created" | "deduplicated" | "updated" | "deleted";
  teamId: string;
  partitionId: string;
  partitionKey: string;
  storageTier: StoragePartitionTier;
  status: StoragePartitionStatus;
  version: number;
  backupChecksum: string;
  auditChecksum: string;
  actorUserId: string;
}

export type StoragePartitionCloudEvent =
  CloudEventEnvelope<StoragePartitionEventData>;

export interface CreateStoragePartitionResult {
  featureId: typeof STORAGE_PARTITIONS_FEATURE_ID;
  record: StoragePartitionRecord;
  deduplicated: boolean;
  event: StoragePartitionCloudEvent;
}

export interface ListStoragePartitionsResult {
  featureId: typeof STORAGE_PARTITIONS_FEATURE_ID;
  items: StoragePartitionRecord[];
  total: number;
}

export interface UpdateStoragePartitionResult {
  featureId: typeof STORAGE_PARTITIONS_FEATURE_ID;
  record: StoragePartitionRecord;
  event: StoragePartitionCloudEvent;
}

export interface DeleteStoragePartitionResult {
  featureId: typeof STORAGE_PARTITIONS_FEATURE_ID;
  deleted: true;
  id: string;
  teamId: string;
  event: StoragePartitionCloudEvent;
}

export class StoragePartitionError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    options?: {
      retryAfterSec?: number;
      details?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = "StoragePartitionError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = options?.retryAfterSec;
    this.details = options?.details;
  }
}
