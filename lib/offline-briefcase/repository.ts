import { randomUUID } from "node:crypto";
import type {
  BriefcaseStatus,
  OfflineBriefcaseRecord,
  OfflineBriefcaseUsageEventRecord,
} from "./types";

export interface OfflineBriefcaseRepository {
  findById(teamId: string, id: string): Promise<OfflineBriefcaseRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<OfflineBriefcaseRecord | null>;
  list(params: {
    teamId: string;
    status?: BriefcaseStatus;
    recipientUserId?: string;
    limit: number;
  }): Promise<OfflineBriefcaseRecord[]>;
  create(
    record: Omit<OfflineBriefcaseRecord, "createdAt" | "updatedAt">,
  ): Promise<OfflineBriefcaseRecord>;
  updateWithOptimisticLock(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    patch: Partial<
      Pick<
        OfflineBriefcaseRecord,
        | "status"
        | "leaseTokenSignature"
        | "leaseExpiresAt"
        | "wipedAt"
        | "encryptedPayloadB64"
      >
    >;
  }): Promise<OfflineBriefcaseRecord | null>;
  deleteCascade(teamId: string, id: string): Promise<boolean>;
  appendUsageEvent(
    event: Omit<OfflineBriefcaseUsageEventRecord, "id" | "createdAt">,
  ): Promise<OfflineBriefcaseUsageEventRecord>;
  listUsageEvents(teamId: string): Promise<OfflineBriefcaseUsageEventRecord[]>;
}

interface PrismaBriefcaseClientLike {
  offlineBriefcaseBundle: {
    findFirst(
      args: Record<string, unknown>,
    ): Promise<Record<string, unknown> | null>;
    findMany(
      args: Record<string, unknown>,
    ): Promise<Array<Record<string, unknown>>>;
    create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
    updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
    deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
  offlineBriefcaseUsageEvent: {
    create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
    findMany(
      args: Record<string, unknown>,
    ): Promise<Array<Record<string, unknown>>>;
    deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function mapBundleRow(row: Record<string, unknown>): OfflineBriefcaseRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    documentId: String(row.documentId),
    recipientUserId: String(row.recipientUserId),
    title: String(row.title),
    status: String(row.status) as BriefcaseStatus,
    cipherAlgorithm: String(row.cipherAlgorithm),
    encryptedPayloadB64: String(row.encryptedPayloadB64),
    ivHex: String(row.ivHex),
    authTagHex: String(row.authTagHex),
    leaseTokenSignature: String(row.leaseTokenSignature),
    leaseExpiresAt: toIso(row.leaseExpiresAt),
    maxClockSkewSec: Number(row.maxClockSkewSec),
    execBriefDigest: String(row.execBriefDigest),
    wipedAt: row.wipedAt ? toIso(row.wipedAt) : null,
    idempotencyKey: row.idempotencyKey ? String(row.idempotencyKey) : null,
    version: Number(row.version),
    deletedAt: row.deletedAt ? toIso(row.deletedAt) : null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapUsageRow(
  row: Record<string, unknown>,
): OfflineBriefcaseUsageEventRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    bundleId: row.bundleId ? String(row.bundleId) : null,
    actorId: String(row.actorId),
    eventType: String(row.eventType),
    units: Number(row.units),
    idempotencyKey: String(row.idempotencyKey),
    eventHash: String(row.eventHash),
    metadataJson: (row.metadataJson as Record<string, unknown>) ?? {},
    createdAt: toIso(row.createdAt),
  };
}

export class PrismaOfflineBriefcaseRepository implements OfflineBriefcaseRepository {
  private readonly injectedPrisma?: PrismaBriefcaseClientLike;

  constructor(prismaClient?: PrismaBriefcaseClientLike) {
    this.injectedPrisma = prismaClient;
  }

  private async getClient(): Promise<PrismaBriefcaseClientLike> {
    if (this.injectedPrisma) return this.injectedPrisma;
    const mod = await import("@/lib/prisma");
    return mod.default as unknown as PrismaBriefcaseClientLike;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<OfflineBriefcaseRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.offlineBriefcaseBundle.findFirst({
      where: { teamId, id, deletedAt: null },
    });
    return row ? mapBundleRow(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<OfflineBriefcaseRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.offlineBriefcaseBundle.findFirst({
      where: { teamId, idempotencyKey, deletedAt: null },
    });
    return row ? mapBundleRow(row) : null;
  }

  async list(params: {
    teamId: string;
    status?: BriefcaseStatus;
    recipientUserId?: string;
    limit: number;
  }): Promise<OfflineBriefcaseRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.offlineBriefcaseBundle.findMany({
      where: {
        teamId: params.teamId,
        deletedAt: null,
        ...(params.status ? { status: params.status } : {}),
        ...(params.recipientUserId
          ? { recipientUserId: params.recipientUserId }
          : {}),
      },
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
    return rows.map(mapBundleRow);
  }

  async create(
    record: Omit<OfflineBriefcaseRecord, "createdAt" | "updatedAt">,
  ): Promise<OfflineBriefcaseRecord> {
    const prisma = await this.getClient();
    const row = await prisma.offlineBriefcaseBundle.create({
      data: {
        id: record.id,
        teamId: record.teamId,
        documentId: record.documentId,
        recipientUserId: record.recipientUserId,
        title: record.title,
        status: record.status,
        cipherAlgorithm: record.cipherAlgorithm,
        encryptedPayloadB64: record.encryptedPayloadB64,
        ivHex: record.ivHex,
        authTagHex: record.authTagHex,
        leaseTokenSignature: record.leaseTokenSignature,
        leaseExpiresAt: new Date(record.leaseExpiresAt),
        maxClockSkewSec: record.maxClockSkewSec,
        execBriefDigest: record.execBriefDigest,
        wipedAt: record.wipedAt ? new Date(record.wipedAt) : null,
        idempotencyKey: record.idempotencyKey,
        version: record.version,
        deletedAt: null,
      },
    });
    return mapBundleRow(row);
  }

  async updateWithOptimisticLock(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    patch: Partial<
      Pick<
        OfflineBriefcaseRecord,
        | "status"
        | "leaseTokenSignature"
        | "leaseExpiresAt"
        | "wipedAt"
        | "encryptedPayloadB64"
      >
    >;
  }): Promise<OfflineBriefcaseRecord | null> {
    const prisma = await this.getClient();
    const data: Record<string, unknown> = {
      version: params.expectedVersion + 1,
    };
    if (params.patch.status !== undefined) data.status = params.patch.status;
    if (params.patch.leaseTokenSignature !== undefined) {
      data.leaseTokenSignature = params.patch.leaseTokenSignature;
    }
    if (params.patch.leaseExpiresAt !== undefined) {
      data.leaseExpiresAt = new Date(params.patch.leaseExpiresAt);
    }
    if (params.patch.wipedAt !== undefined) {
      data.wipedAt = params.patch.wipedAt
        ? new Date(params.patch.wipedAt)
        : null;
    }
    if (params.patch.encryptedPayloadB64 !== undefined) {
      data.encryptedPayloadB64 = params.patch.encryptedPayloadB64;
    }
    const updated = await prisma.offlineBriefcaseBundle.updateMany({
      where: {
        teamId: params.teamId,
        id: params.id,
        version: params.expectedVersion,
        deletedAt: null,
      },
      data,
    });
    if (updated.count === 0) return null;
    return this.findById(params.teamId, params.id);
  }

  async deleteCascade(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getClient();
    await prisma.offlineBriefcaseUsageEvent.deleteMany({
      where: { teamId, bundleId: id },
    });
    const res = await prisma.offlineBriefcaseBundle.deleteMany({
      where: { teamId, id },
    });
    return res.count > 0;
  }

  async appendUsageEvent(
    event: Omit<OfflineBriefcaseUsageEventRecord, "id" | "createdAt">,
  ): Promise<OfflineBriefcaseUsageEventRecord> {
    const prisma = await this.getClient();
    const row = await prisma.offlineBriefcaseUsageEvent.create({
      data: {
        id: randomUUID(),
        teamId: event.teamId,
        bundleId: event.bundleId,
        actorId: event.actorId,
        eventType: event.eventType,
        units: event.units,
        idempotencyKey: event.idempotencyKey,
        eventHash: event.eventHash,
        metadataJson: event.metadataJson,
      },
    });
    return mapUsageRow(row);
  }

  async listUsageEvents(
    teamId: string,
  ): Promise<OfflineBriefcaseUsageEventRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.offlineBriefcaseUsageEvent.findMany({
      where: { teamId },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapUsageRow);
  }
}

export class InMemoryOfflineBriefcaseRepository implements OfflineBriefcaseRepository {
  private readonly bundles = new Map<string, OfflineBriefcaseRecord>();
  private readonly usageEvents: OfflineBriefcaseUsageEventRecord[] = [];
  private readonly deletedIds = new Set<string>();

  async findById(
    teamId: string,
    id: string,
  ): Promise<OfflineBriefcaseRecord | null> {
    const rec = this.bundles.get(`${teamId}:${id}`);
    if (!rec || rec.deletedAt || this.deletedIds.has(`${teamId}:${id}`))
      return null;
    return { ...rec };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<OfflineBriefcaseRecord | null> {
    for (const rec of this.bundles.values()) {
      if (
        rec.teamId === teamId &&
        rec.idempotencyKey === idempotencyKey &&
        !rec.deletedAt
      ) {
        return { ...rec };
      }
    }
    return null;
  }

  async list(params: {
    teamId: string;
    status?: BriefcaseStatus;
    recipientUserId?: string;
    limit: number;
  }): Promise<OfflineBriefcaseRecord[]> {
    return Array.from(this.bundles.values())
      .filter((r) => {
        if (r.teamId !== params.teamId || r.deletedAt) return false;
        if (params.status && r.status !== params.status) return false;
        if (
          params.recipientUserId &&
          r.recipientUserId !== params.recipientUserId
        )
          return false;
        return true;
      })
      .slice(0, params.limit)
      .map((r) => ({ ...r }));
  }

  async create(
    record: Omit<OfflineBriefcaseRecord, "createdAt" | "updatedAt">,
  ): Promise<OfflineBriefcaseRecord> {
    const now = new Date().toISOString();
    const created: OfflineBriefcaseRecord = {
      ...record,
      createdAt: now,
      updatedAt: now,
    };
    this.bundles.set(`${record.teamId}:${record.id}`, created);
    return { ...created };
  }

  async updateWithOptimisticLock(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    patch: Partial<
      Pick<
        OfflineBriefcaseRecord,
        | "status"
        | "leaseTokenSignature"
        | "leaseExpiresAt"
        | "wipedAt"
        | "encryptedPayloadB64"
      >
    >;
  }): Promise<OfflineBriefcaseRecord | null> {
    const key = `${params.teamId}:${params.id}`;
    const existing = this.bundles.get(key);
    if (
      !existing ||
      existing.deletedAt ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: OfflineBriefcaseRecord = {
      ...existing,
      ...params.patch,
      version: existing.version + 1,
      updatedAt: new Date().toISOString(),
    };
    this.bundles.set(key, updated);
    return { ...updated };
  }

  async deleteCascade(teamId: string, id: string): Promise<boolean> {
    const key = `${teamId}:${id}`;
    const existed = this.bundles.delete(key);
    this.deletedIds.add(key);
    for (let i = this.usageEvents.length - 1; i >= 0; i--) {
      if (
        this.usageEvents[i].teamId === teamId &&
        this.usageEvents[i].bundleId === id
      ) {
        this.usageEvents.splice(i, 1);
      }
    }
    return existed;
  }

  async appendUsageEvent(
    event: Omit<OfflineBriefcaseUsageEventRecord, "id" | "createdAt">,
  ): Promise<OfflineBriefcaseUsageEventRecord> {
    const rec: OfflineBriefcaseUsageEventRecord = {
      ...event,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.usageEvents.push(rec);
    return { ...rec };
  }

  async listUsageEvents(
    teamId: string,
  ): Promise<OfflineBriefcaseUsageEventRecord[]> {
    return this.usageEvents
      .filter((e) => e.teamId === teamId)
      .map((e) => ({ ...e }));
  }
}
