import {
  STORAGE_PARTITION_STATUSES,
  STORAGE_PARTITION_TIERS,
  type CreateStoragePartitionPersistenceInput,
  type ListStoragePartitionsQuery,
  type StoragePartitionRecord,
  type StoragePartitionStatus,
  type StoragePartitionTier,
  type UpdateStoragePartitionPersistenceInput,
} from "./types";

export interface PrismaStoragePartitionRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  partitionKey: string;
  storageTier: string;
  rangeStart: string;
  rangeEnd: string;
  rowCount: number;
  sizeBytes: bigint | number;
  backupChecksum: string;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface StoragePartitionCatalogDelegate {
  findFirst: (args: {
    where: Record<string, unknown>;
  }) => Promise<PrismaStoragePartitionRow | null>;
  findUnique: (args: {
    where: Record<string, unknown>;
  }) => Promise<PrismaStoragePartitionRow | null>;
  findMany: (args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, "asc" | "desc">;
    take?: number;
  }) => Promise<PrismaStoragePartitionRow[]>;
  create: (args: {
    data: Record<string, unknown>;
  }) => Promise<PrismaStoragePartitionRow>;
  updateMany: (args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }) => Promise<{ count: number }>;
  deleteMany: (args: {
    where: Record<string, unknown>;
  }) => Promise<{ count: number }>;
}

export interface StoragePartitionPrismaClient {
  storagePartitionCatalog: StoragePartitionCatalogDelegate;
}

export interface StoragePartitionsRepository {
  findById(teamId: string, id: string): Promise<StoragePartitionRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<StoragePartitionRecord | null>;
  list(query: ListStoragePartitionsQuery): Promise<StoragePartitionRecord[]>;
  create(
    input: CreateStoragePartitionPersistenceInput,
  ): Promise<StoragePartitionRecord>;
  updateWithOptimisticLock(
    input: UpdateStoragePartitionPersistenceInput,
  ): Promise<StoragePartitionRecord | null>;
  delete(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean>;
}

function normalizeStatus(raw: string): StoragePartitionStatus {
  const upper = raw.toUpperCase();
  if ((STORAGE_PARTITION_STATUSES as readonly string[]).includes(upper)) {
    return upper as StoragePartitionStatus;
  }
  return "DEGRADED";
}

function normalizeTier(raw: string): StoragePartitionTier {
  const upper = raw.toUpperCase();
  if ((STORAGE_PARTITION_TIERS as readonly string[]).includes(upper)) {
    return upper as StoragePartitionTier;
  }
  return "HOT";
}

function normalizePayloadJson(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function mapPrismaRowToRecord(
  row: PrismaStoragePartitionRow,
): StoragePartitionRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    partitionKey: row.partitionKey,
    storageTier: normalizeTier(row.storageTier),
    rangeStart: row.rangeStart,
    rangeEnd: row.rangeEnd,
    rowCount: row.rowCount,
    sizeBytes: Number(row.sizeBytes),
    backupChecksum: row.backupChecksum,
    status: normalizeStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: normalizePayloadJson(row.payloadJson),
    createdByUserId: row.createdByUserId,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };
}

/**
 * PostgreSQL-backed repository for StoragePartitionCatalog using lazy dynamic
 * Prisma client loading (no top-level static prisma import).
 */
export class PrismaStoragePartitionsRepository implements StoragePartitionsRepository {
  private readonly prismaOverride?: StoragePartitionPrismaClient;

  constructor(prismaOverride?: StoragePartitionPrismaClient) {
    this.prismaOverride = prismaOverride;
  }

  private async getClient(): Promise<StoragePartitionPrismaClient> {
    if (this.prismaOverride) {
      return this.prismaOverride;
    }
    const prismaModule = await import("@/lib/prisma");
    return prismaModule.default as unknown as StoragePartitionPrismaClient;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<StoragePartitionRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.storagePartitionCatalog.findFirst({
      where: { id, teamId },
    });
    return row ? mapPrismaRowToRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<StoragePartitionRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.storagePartitionCatalog.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapPrismaRowToRecord(row) : null;
  }

  async list(
    query: ListStoragePartitionsQuery,
  ): Promise<StoragePartitionRecord[]> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = {
      teamId: query.teamId,
    };
    if (query.status) {
      where.status = query.status;
    }
    if (query.storageTier) {
      where.storageTier = query.storageTier;
    }
    if (query.partitionKey) {
      where.partitionKey = query.partitionKey;
    }
    const rows = await prisma.storagePartitionCatalog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: query.limit,
    });
    return rows.map(mapPrismaRowToRecord);
  }

  async create(
    input: CreateStoragePartitionPersistenceInput,
  ): Promise<StoragePartitionRecord> {
    const prisma = await this.getClient();
    const row = await prisma.storagePartitionCatalog.create({
      data: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        partitionKey: input.partitionKey,
        storageTier: input.storageTier,
        rangeStart: input.rangeStart,
        rangeEnd: input.rangeEnd,
        rowCount: input.rowCount,
        sizeBytes: BigInt(input.sizeBytes),
        backupChecksum: input.backupChecksum,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
      },
    });
    return mapPrismaRowToRecord(row);
  }

  async updateWithOptimisticLock(
    input: UpdateStoragePartitionPersistenceInput,
  ): Promise<StoragePartitionRecord | null> {
    const prisma = await this.getClient();
    const result = await prisma.storagePartitionCatalog.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        storageTier: input.storageTier,
        rowCount: input.rowCount,
        sizeBytes: BigInt(input.sizeBytes),
        backupChecksum: input.backupChecksum,
        status: input.status,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        version: { increment: 1 },
      },
    });

    if (result.count === 0) {
      return null;
    }

    const updated = await prisma.storagePartitionCatalog.findFirst({
      where: {
        id: input.id,
        teamId: input.teamId,
      },
    });
    return updated ? mapPrismaRowToRecord(updated) : null;
  }

  async delete(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = { id, teamId };
    if (expectedVersion !== undefined) {
      where.version = expectedVersion;
    }
    const result = await prisma.storagePartitionCatalog.deleteMany({
      where,
    });
    return result.count > 0;
  }
}
