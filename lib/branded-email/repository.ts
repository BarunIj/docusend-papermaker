import { randomUUID } from "node:crypto";
import type {
  BrandedEmailDeliveryRecord,
  BrandedEmailDirection,
  BrandedEmailStatus,
  ListBrandedEmailsQuery,
} from "./types";

export interface CreateBrandedEmailRepoData {
  teamId: string;
  idempotencyKey: string;
  senderDomain: string;
  recipientEmail: string;
  direction: BrandedEmailDirection;
  dkimSignature: string;
  enqueueMs: number;
  status: BrandedEmailStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateBrandedEmailRepoData {
  teamId: string;
  id: string;
  expectedVersion: number;
  nextVersion: number;
  status: BrandedEmailStatus;
  enqueueMs: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface BrandedEmailRepository {
  findById(
    teamId: string,
    id: string,
  ): Promise<BrandedEmailDeliveryRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<BrandedEmailDeliveryRecord | null>;
  listByTeam(
    query: ListBrandedEmailsQuery,
  ): Promise<BrandedEmailDeliveryRecord[]>;
  create(data: CreateBrandedEmailRepoData): Promise<BrandedEmailDeliveryRecord>;
  updateWithOptimisticLock(
    data: UpdateBrandedEmailRepoData,
  ): Promise<BrandedEmailDeliveryRecord | null>;
  deleteById(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean>;
}

export interface CommsDeliveryLogRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  senderDomain: string;
  recipientEmail: string;
  direction: string;
  dkimSignature: string;
  enqueueMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface CommsDeliveryLogDelegate {
  findFirst(args: {
    where: Record<string, unknown>;
  }): Promise<CommsDeliveryLogRow | null>;
  findUnique(args: {
    where: {
      teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
    };
  }): Promise<CommsDeliveryLogRow | null>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy: { createdAt: "desc" | "asc" };
    take: number;
  }): Promise<CommsDeliveryLogRow[]>;
  create(args: { data: Record<string, unknown> }): Promise<CommsDeliveryLogRow>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface CommsDeliveryLogPrismaClient {
  commsDeliveryLog: CommsDeliveryLogDelegate;
}

function normalizeDirection(raw: string): BrandedEmailDirection {
  return raw === "INBOUND_REPLY" ? "INBOUND_REPLY" : "OUTBOUND";
}

function normalizeStatus(raw: string): BrandedEmailStatus {
  if (
    raw === "QUEUED" ||
    raw === "DELIVERED" ||
    raw === "BOUNCED" ||
    raw === "DEGRADED"
  ) {
    return raw;
  }
  return "QUEUED";
}

function normalizePayloadJson(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

function mapRowToRecord(row: CommsDeliveryLogRow): BrandedEmailDeliveryRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    senderDomain: row.senderDomain,
    recipientEmail: row.recipientEmail,
    direction: normalizeDirection(row.direction),
    dkimSignature: row.dkimSignature,
    enqueueMs: row.enqueueMs,
    status: normalizeStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: normalizePayloadJson(row.payloadJson),
    createdByUserId: row.createdByUserId,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };
}

export class PrismaBrandedEmailRepository implements BrandedEmailRepository {
  private readonly injectedPrisma?: CommsDeliveryLogPrismaClient;

  constructor(prismaClient?: CommsDeliveryLogPrismaClient) {
    this.injectedPrisma = prismaClient;
  }

  private async getClient(): Promise<CommsDeliveryLogPrismaClient> {
    if (this.injectedPrisma) {
      return this.injectedPrisma;
    }
    const { default: prisma } = await import("@/lib/prisma");
    return prisma as unknown as CommsDeliveryLogPrismaClient;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<BrandedEmailDeliveryRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.commsDeliveryLog.findFirst({
      where: { id, teamId },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<BrandedEmailDeliveryRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.commsDeliveryLog.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async listByTeam(
    query: ListBrandedEmailsQuery,
  ): Promise<BrandedEmailDeliveryRecord[]> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = { teamId: query.teamId };
    if (query.direction) {
      where.direction = query.direction;
    }
    if (query.status) {
      where.status = query.status;
    }
    if (query.senderDomain) {
      where.senderDomain = query.senderDomain;
    }
    const rows = await prisma.commsDeliveryLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: query.limit ?? 50,
    });
    return rows.map(mapRowToRecord);
  }

  async create(
    data: CreateBrandedEmailRepoData,
  ): Promise<BrandedEmailDeliveryRecord> {
    const prisma = await this.getClient();
    const row = await prisma.commsDeliveryLog.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        senderDomain: data.senderDomain,
        recipientEmail: data.recipientEmail,
        direction: data.direction,
        dkimSignature: data.dkimSignature,
        enqueueMs: data.enqueueMs,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRowToRecord(row);
  }

  async updateWithOptimisticLock(
    data: UpdateBrandedEmailRepoData,
  ): Promise<BrandedEmailDeliveryRecord | null> {
    const prisma = await this.getClient();
    const result = await prisma.commsDeliveryLog.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: {
        status: data.status,
        enqueueMs: data.enqueueMs,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        version: data.nextVersion,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(data.teamId, data.id);
  }

  async deleteById(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = { id, teamId };
    if (expectedVersion !== undefined) {
      where.version = expectedVersion;
    }
    const result = await prisma.commsDeliveryLog.deleteMany({ where });
    return result.count > 0;
  }
}

export class InMemoryBrandedEmailRepository implements BrandedEmailRepository {
  private readonly records = new Map<string, BrandedEmailDeliveryRecord>();

  async findById(
    teamId: string,
    id: string,
  ): Promise<BrandedEmailDeliveryRecord | null> {
    const rec = this.records.get(id);
    if (!rec || rec.teamId !== teamId) {
      return null;
    }
    return { ...rec, payloadJson: { ...rec.payloadJson } };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<BrandedEmailDeliveryRecord | null> {
    for (const rec of this.records.values()) {
      if (rec.teamId === teamId && rec.idempotencyKey === idempotencyKey) {
        return { ...rec, payloadJson: { ...rec.payloadJson } };
      }
    }
    return null;
  }

  async listByTeam(
    query: ListBrandedEmailsQuery,
  ): Promise<BrandedEmailDeliveryRecord[]> {
    const filtered: BrandedEmailDeliveryRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.teamId !== query.teamId) continue;
      if (query.direction && rec.direction !== query.direction) continue;
      if (query.status && rec.status !== query.status) continue;
      if (query.senderDomain && rec.senderDomain !== query.senderDomain)
        continue;
      filtered.push({ ...rec, payloadJson: { ...rec.payloadJson } });
    }
    filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return filtered.slice(0, query.limit ?? 50);
  }

  async create(
    data: CreateBrandedEmailRepoData,
  ): Promise<BrandedEmailDeliveryRecord> {
    const existing = await this.findByIdempotencyKey(
      data.teamId,
      data.idempotencyKey,
    );
    if (existing) {
      const conflictError = new Error(
        "Unique constraint failed on uq_f26_team_idempotency",
      ) as Error & { code?: string };
      conflictError.code = "P2002";
      throw conflictError;
    }
    const nowIso = new Date().toISOString();
    const record: BrandedEmailDeliveryRecord = {
      id: `f26_${randomUUID()}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      senderDomain: data.senderDomain,
      recipientEmail: data.recipientEmail,
      direction: data.direction,
      dkimSignature: data.dkimSignature,
      enqueueMs: data.enqueueMs,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      createdByUserId: data.createdByUserId,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.records.set(record.id, record);
    return { ...record, payloadJson: { ...record.payloadJson } };
  }

  async updateWithOptimisticLock(
    data: UpdateBrandedEmailRepoData,
  ): Promise<BrandedEmailDeliveryRecord | null> {
    const existing = this.records.get(data.id);
    if (
      !existing ||
      existing.teamId !== data.teamId ||
      existing.version !== data.expectedVersion
    ) {
      return null;
    }
    const updated: BrandedEmailDeliveryRecord = {
      ...existing,
      status: data.status,
      enqueueMs: data.enqueueMs,
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      version: data.nextVersion,
      updatedAt: new Date().toISOString(),
    };
    this.records.set(data.id, updated);
    return { ...updated, payloadJson: { ...updated.payloadJson } };
  }

  async deleteById(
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
