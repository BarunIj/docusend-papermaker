import { randomUUID } from "node:crypto";

import type { CloudEventsOutboxRecord, OutboxStatus } from "./types";

export interface CreateOutboxRecordData {
  teamId: string;
  idempotencyKey: string;
  eventType: string;
  source: string;
  subject: string;
  attemptCount: number;
  maxAttempts: number;
  status: OutboxStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  deliveredAt: Date | null;
}

export interface UpdateOutboxRecordParams {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: OutboxStatus;
  attemptCount: number;
  deliveredAt: Date | null;
  payloadJson: Record<string, unknown>;
  auditChecksum: string;
}

export interface ListOutboxFilter {
  teamId: string;
  status?: OutboxStatus;
  eventType?: string;
  limit: number;
  offset: number;
}

export interface CloudEventsOutboxRepository {
  list(
    filter: ListOutboxFilter,
  ): Promise<{ items: CloudEventsOutboxRecord[]; total: number }>;
  findById(teamId: string, id: string): Promise<CloudEventsOutboxRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CloudEventsOutboxRecord | null>;
  create(data: CreateOutboxRecordData): Promise<CloudEventsOutboxRecord>;
  updateWithOptimisticLock(
    params: UpdateOutboxRecordParams,
  ): Promise<CloudEventsOutboxRecord | null>;
  delete(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean>;
}

export interface PrismaCloudEventsOutboxRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  eventType: string;
  source: string;
  subject: string;
  attemptCount: number;
  maxAttempts: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  deliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PrismaCloudEventsOutboxDelegate {
  findMany(args: {
    where: Record<string, unknown>;
    orderBy: Record<string, "asc" | "desc">;
    take: number;
    skip: number;
  }): Promise<PrismaCloudEventsOutboxRow[]>;
  count(args: { where: Record<string, unknown> }): Promise<number>;
  findFirst(args: {
    where: Record<string, unknown>;
  }): Promise<PrismaCloudEventsOutboxRow | null>;
  findUnique(args: {
    where: {
      teamId_idempotencyKey: {
        teamId: string;
        idempotencyKey: string;
      };
    };
  }): Promise<PrismaCloudEventsOutboxRow | null>;
  create(args: {
    data: CreateOutboxRecordData;
  }): Promise<PrismaCloudEventsOutboxRow>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface PrismaClientWithCloudEventsOutbox {
  cloudEventsOutbox: PrismaCloudEventsOutboxDelegate;
}

function mapRowToRecord(
  row: PrismaCloudEventsOutboxRow,
): CloudEventsOutboxRecord {
  const payloadJson =
    row.payloadJson !== null &&
    typeof row.payloadJson === "object" &&
    !Array.isArray(row.payloadJson)
      ? (row.payloadJson as Record<string, unknown>)
      : {};
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    eventType: row.eventType,
    source: row.source,
    subject: row.subject,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    status: row.status as OutboxStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson,
    createdByUserId: row.createdByUserId,
    deliveredAt: row.deliveredAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaCloudEventsOutboxRepository implements CloudEventsOutboxRepository {
  private readonly injectedPrisma?: PrismaClientWithCloudEventsOutbox;

  constructor(prismaClient?: PrismaClientWithCloudEventsOutbox) {
    this.injectedPrisma = prismaClient;
  }

  private async getPrisma(): Promise<PrismaClientWithCloudEventsOutbox> {
    if (this.injectedPrisma) {
      return this.injectedPrisma;
    }
    const { default: prisma } = await import("@/lib/prisma");
    return prisma as unknown as PrismaClientWithCloudEventsOutbox;
  }

  async list(
    filter: ListOutboxFilter,
  ): Promise<{ items: CloudEventsOutboxRecord[]; total: number }> {
    const prisma = await this.getPrisma();
    const where: Record<string, unknown> = { teamId: filter.teamId };
    if (filter.status) {
      where.status = filter.status;
    }
    if (filter.eventType) {
      where.eventType = filter.eventType;
    }

    const [rows, total] = await Promise.all([
      prisma.cloudEventsOutbox.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: filter.limit,
        skip: filter.offset,
      }),
      prisma.cloudEventsOutbox.count({ where }),
    ]);

    return {
      items: rows.map(mapRowToRecord),
      total,
    };
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<CloudEventsOutboxRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.cloudEventsOutbox.findFirst({
      where: { id, teamId },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CloudEventsOutboxRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.cloudEventsOutbox.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async create(data: CreateOutboxRecordData): Promise<CloudEventsOutboxRecord> {
    const prisma = await this.getPrisma();
    const row = await prisma.cloudEventsOutbox.create({ data });
    return mapRowToRecord(row);
  }

  async updateWithOptimisticLock(
    params: UpdateOutboxRecordParams,
  ): Promise<CloudEventsOutboxRecord | null> {
    const prisma = await this.getPrisma();
    const result = await prisma.cloudEventsOutbox.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: {
        status: params.status,
        attemptCount: params.attemptCount,
        deliveredAt: params.deliveredAt,
        payloadJson: params.payloadJson,
        auditChecksum: params.auditChecksum,
        version: params.expectedVersion + 1,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(params.teamId, params.id);
  }

  async delete(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean> {
    const prisma = await this.getPrisma();
    const where: Record<string, unknown> = { id, teamId };
    if (expectedVersion !== undefined) {
      where.version = expectedVersion;
    }
    const result = await prisma.cloudEventsOutbox.deleteMany({ where });
    return result.count > 0;
  }
}

export class InMemoryCloudEventsOutboxRepository implements CloudEventsOutboxRepository {
  private readonly records = new Map<string, CloudEventsOutboxRecord>();

  async list(
    filter: ListOutboxFilter,
  ): Promise<{ items: CloudEventsOutboxRecord[]; total: number }> {
    const matching = Array.from(this.records.values())
      .filter((record) => {
        if (record.teamId !== filter.teamId) return false;
        if (filter.status && record.status !== filter.status) return false;
        if (filter.eventType && record.eventType !== filter.eventType) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    return {
      items: matching.slice(filter.offset, filter.offset + filter.limit),
      total: matching.length,
    };
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<CloudEventsOutboxRecord | null> {
    const record = this.records.get(id);
    if (!record || record.teamId !== teamId) return null;
    return { ...record, payloadJson: { ...record.payloadJson } };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CloudEventsOutboxRecord | null> {
    for (const record of this.records.values()) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey
      ) {
        return { ...record, payloadJson: { ...record.payloadJson } };
      }
    }
    return null;
  }

  async create(data: CreateOutboxRecordData): Promise<CloudEventsOutboxRecord> {
    const now = new Date();
    const record: CloudEventsOutboxRecord = {
      id: `ce_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
      ...data,
      payloadJson: { ...data.payloadJson },
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record, payloadJson: { ...record.payloadJson } };
  }

  async updateWithOptimisticLock(
    params: UpdateOutboxRecordParams,
  ): Promise<CloudEventsOutboxRecord | null> {
    const existing = this.records.get(params.id);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: CloudEventsOutboxRecord = {
      ...existing,
      status: params.status,
      attemptCount: params.attemptCount,
      deliveredAt: params.deliveredAt,
      payloadJson: { ...params.payloadJson },
      auditChecksum: params.auditChecksum,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.records.set(updated.id, updated);
    return { ...updated, payloadJson: { ...updated.payloadJson } };
  }

  async delete(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean> {
    const existing = this.records.get(id);
    if (!existing || existing.teamId !== teamId) {
      return false;
    }
    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      return false;
    }
    return this.records.delete(id);
  }
}
