import { generateEventId, generateVaultId } from "./crypto";
import type {
  CovenantItem,
  CreateUsageEventData,
  CreateVaultRecordData,
  EarnoutMilestone,
  ListPostCloseVaultsOptions,
  PostCloseUsageEventRecord,
  PostCloseVaultRecord,
  StorageTier,
  UpdateVaultRecordData,
  VaultStatus,
} from "./types";

export interface PostCloseVaultRepository {
  findById(
    teamId: string,
    id: string,
    options?: { includeDeleted?: boolean },
  ): Promise<PostCloseVaultRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PostCloseVaultRecord | null>;
  list(options: ListPostCloseVaultsOptions): Promise<PostCloseVaultRecord[]>;
  create(data: CreateVaultRecordData): Promise<PostCloseVaultRecord>;
  updateOptimistic(
    data: UpdateVaultRecordData,
  ): Promise<PostCloseVaultRecord | null>;
  deleteCascading(
    teamId: string,
    id: string,
    expectedVersion: number,
  ): Promise<boolean>;
  appendUsageEvent(
    data: CreateUsageEventData,
  ): Promise<PostCloseUsageEventRecord>;
  listUsageEvents(
    teamId: string,
    vaultId?: string,
  ): Promise<PostCloseUsageEventRecord[]>;
}

interface RawPrismaVaultRow {
  id: string;
  teamId: string;
  dealId: string;
  title: string;
  status: string;
  storageTier: string;
  wormSealed: boolean;
  wormRetentionUntil: Date;
  closingBinderDigest: string;
  covenantsJson: unknown;
  earnoutMilestonesJson: unknown;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface RawPrismaUsageEventRow {
  id: string;
  teamId: string;
  vaultId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: unknown;
  createdAt: Date;
}

function normalizeCovenants(value: unknown): CovenantItem[] {
  if (!Array.isArray(value)) return [];
  return value as CovenantItem[];
}

function normalizeMilestones(value: unknown): EarnoutMilestone[] {
  if (!Array.isArray(value)) return [];
  return value as EarnoutMilestone[];
}

function normalizeMetadata(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function mapVaultRow(row: RawPrismaVaultRow): PostCloseVaultRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    dealId: row.dealId,
    title: row.title,
    status: row.status as VaultStatus,
    storageTier: row.storageTier as StorageTier,
    wormSealed: row.wormSealed,
    wormRetentionUntil: new Date(row.wormRetentionUntil),
    closingBinderDigest: row.closingBinderDigest,
    covenantsJson: normalizeCovenants(row.covenantsJson),
    earnoutMilestonesJson: normalizeMilestones(row.earnoutMilestonesJson),
    idempotencyKey: row.idempotencyKey,
    version: row.version,
    deletedAt: row.deletedAt ? new Date(row.deletedAt) : null,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function mapUsageEventRow(
  row: RawPrismaUsageEventRow,
): PostCloseUsageEventRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    vaultId: row.vaultId,
    actorId: row.actorId,
    eventType: row.eventType,
    units: row.units,
    idempotencyKey: row.idempotencyKey,
    eventHash: row.eventHash,
    metadataJson: normalizeMetadata(row.metadataJson),
    createdAt: new Date(row.createdAt),
  };
}

export interface PrismaClientLike {
  postCloseHandoverVault: {
    findFirst: (
      args: Record<string, unknown>,
    ) => Promise<RawPrismaVaultRow | null>;
    findUnique: (
      args: Record<string, unknown>,
    ) => Promise<RawPrismaVaultRow | null>;
    findMany: (args: Record<string, unknown>) => Promise<RawPrismaVaultRow[]>;
    create: (args: Record<string, unknown>) => Promise<RawPrismaVaultRow>;
    updateMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
    deleteMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
  postCloseHandoverUsageEvent: {
    create: (args: Record<string, unknown>) => Promise<RawPrismaUsageEventRow>;
    findUnique: (
      args: Record<string, unknown>,
    ) => Promise<RawPrismaUsageEventRow | null>;
    findMany: (
      args: Record<string, unknown>,
    ) => Promise<RawPrismaUsageEventRow[]>;
    deleteMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
}

export class PrismaPostCloseVaultRepository implements PostCloseVaultRepository {
  private prismaInstance: PrismaClientLike | null;

  constructor(prismaClient?: PrismaClientLike) {
    this.prismaInstance = prismaClient ?? null;
  }

  private async getPrisma(): Promise<PrismaClientLike> {
    if (this.prismaInstance) {
      return this.prismaInstance;
    }
    const { default: prisma } = await import("@/lib/prisma");
    this.prismaInstance = prisma as unknown as PrismaClientLike;
    return this.prismaInstance;
  }

  async findById(
    teamId: string,
    id: string,
    options?: { includeDeleted?: boolean },
  ): Promise<PostCloseVaultRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.postCloseHandoverVault.findFirst({
      where: {
        id,
        teamId,
        ...(options?.includeDeleted ? {} : { deletedAt: null }),
      },
    });
    return row ? mapVaultRow(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PostCloseVaultRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.postCloseHandoverVault.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    if (!row || row.deletedAt !== null) {
      return null;
    }
    return mapVaultRow(row);
  }

  async list(
    options: ListPostCloseVaultsOptions,
  ): Promise<PostCloseVaultRecord[]> {
    const prisma = await this.getPrisma();
    const where: Record<string, unknown> = {
      teamId: options.teamId,
    };
    if (!options.includeDeleted) {
      where.deletedAt = null;
    }
    if (options.dealId) {
      where.dealId = options.dealId;
    }
    if (options.status) {
      where.status = options.status;
    }
    if (options.storageTier) {
      where.storageTier = options.storageTier;
    }
    const rows = await prisma.postCloseHandoverVault.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: options.limit ?? 100,
    });
    return rows.map(mapVaultRow);
  }

  async create(data: CreateVaultRecordData): Promise<PostCloseVaultRecord> {
    const prisma = await this.getPrisma();
    const row = await prisma.postCloseHandoverVault.create({
      data: {
        ...(data.id ? { id: data.id } : {}),
        teamId: data.teamId,
        dealId: data.dealId,
        title: data.title,
        status: data.status,
        storageTier: data.storageTier,
        wormSealed: data.wormSealed,
        wormRetentionUntil: data.wormRetentionUntil,
        closingBinderDigest: data.closingBinderDigest,
        covenantsJson: data.covenantsJson,
        earnoutMilestonesJson: data.earnoutMilestonesJson,
        idempotencyKey: data.idempotencyKey,
        version: data.version,
      },
    });
    return mapVaultRow(row);
  }

  async updateOptimistic(
    data: UpdateVaultRecordData,
  ): Promise<PostCloseVaultRecord | null> {
    const prisma = await this.getPrisma();
    const updateData: Record<string, unknown> = {
      version: { increment: 1 },
    };
    if (data.title !== undefined) updateData.title = data.title;
    if (data.status !== undefined) updateData.status = data.status;
    if (data.storageTier !== undefined)
      updateData.storageTier = data.storageTier;
    if (data.wormSealed !== undefined) updateData.wormSealed = data.wormSealed;
    if (data.wormRetentionUntil !== undefined) {
      updateData.wormRetentionUntil = data.wormRetentionUntil;
    }
    if (data.closingBinderDigest !== undefined) {
      updateData.closingBinderDigest = data.closingBinderDigest;
    }
    if (data.covenantsJson !== undefined) {
      updateData.covenantsJson = data.covenantsJson;
    }
    if (data.earnoutMilestonesJson !== undefined) {
      updateData.earnoutMilestonesJson = data.earnoutMilestonesJson;
    }

    const result = await prisma.postCloseHandoverVault.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
        deletedAt: null,
      },
      data: updateData,
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(data.teamId, data.id);
  }

  async deleteCascading(
    teamId: string,
    id: string,
    expectedVersion: number,
  ): Promise<boolean> {
    const prisma = await this.getPrisma();
    const result = await prisma.postCloseHandoverVault.deleteMany({
      where: {
        id,
        teamId,
        version: expectedVersion,
        deletedAt: null,
      },
    });
    if (result.count === 0) {
      return false;
    }
    await prisma.postCloseHandoverUsageEvent.deleteMany({
      where: {
        teamId,
        vaultId: id,
      },
    });
    return true;
  }

  async appendUsageEvent(
    data: CreateUsageEventData,
  ): Promise<PostCloseUsageEventRecord> {
    const prisma = await this.getPrisma();
    const existing = await prisma.postCloseHandoverUsageEvent.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId: data.teamId,
          idempotencyKey: data.idempotencyKey,
        },
      },
    });
    if (existing) {
      return mapUsageEventRow(existing);
    }
    const row = await prisma.postCloseHandoverUsageEvent.create({
      data: {
        teamId: data.teamId,
        vaultId: data.vaultId,
        actorId: data.actorId,
        eventType: data.eventType,
        units: data.units,
        idempotencyKey: data.idempotencyKey,
        eventHash: data.eventHash,
        metadataJson: data.metadataJson,
      },
    });
    return mapUsageEventRow(row);
  }

  async listUsageEvents(
    teamId: string,
    vaultId?: string,
  ): Promise<PostCloseUsageEventRecord[]> {
    const prisma = await this.getPrisma();
    const where: Record<string, unknown> = { teamId };
    if (vaultId !== undefined) {
      where.vaultId = vaultId;
    }
    const rows = await prisma.postCloseHandoverUsageEvent.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapUsageEventRow);
  }
}

/**
 * In-memory repository strictly for unit/integration tests.
 */
export class InMemoryPostCloseVaultRepository implements PostCloseVaultRepository {
  private readonly vaults = new Map<string, PostCloseVaultRecord>();
  private readonly events = new Map<string, PostCloseUsageEventRecord>();

  private cloneVault(record: PostCloseVaultRecord): PostCloseVaultRecord {
    return {
      ...record,
      wormRetentionUntil: new Date(record.wormRetentionUntil),
      covenantsJson: record.covenantsJson.map((item) => ({ ...item })),
      earnoutMilestonesJson: record.earnoutMilestonesJson.map((item) => ({
        ...item,
        dependsOn: [...item.dependsOn],
      })),
      deletedAt: record.deletedAt ? new Date(record.deletedAt) : null,
      createdAt: new Date(record.createdAt),
      updatedAt: new Date(record.updatedAt),
    };
  }

  private cloneEvent(
    record: PostCloseUsageEventRecord,
  ): PostCloseUsageEventRecord {
    return {
      ...record,
      metadataJson: { ...record.metadataJson },
      createdAt: new Date(record.createdAt),
    };
  }

  async findById(
    teamId: string,
    id: string,
    options?: { includeDeleted?: boolean },
  ): Promise<PostCloseVaultRecord | null> {
    const found = this.vaults.get(id);
    if (!found || found.teamId !== teamId) return null;
    if (!options?.includeDeleted && found.deletedAt !== null) return null;
    return this.cloneVault(found);
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PostCloseVaultRecord | null> {
    for (const record of this.vaults.values()) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey &&
        record.deletedAt === null
      ) {
        return this.cloneVault(record);
      }
    }
    return null;
  }

  async list(
    options: ListPostCloseVaultsOptions,
  ): Promise<PostCloseVaultRecord[]> {
    const rows: PostCloseVaultRecord[] = [];
    for (const record of this.vaults.values()) {
      if (record.teamId !== options.teamId) continue;
      if (!options.includeDeleted && record.deletedAt !== null) continue;
      if (options.dealId && record.dealId !== options.dealId) continue;
      if (options.status && record.status !== options.status) continue;
      if (options.storageTier && record.storageTier !== options.storageTier) {
        continue;
      }
      rows.push(this.cloneVault(record));
    }
    rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return rows.slice(0, options.limit ?? 100);
  }

  async create(data: CreateVaultRecordData): Promise<PostCloseVaultRecord> {
    const now = new Date();
    const record: PostCloseVaultRecord = {
      id: data.id ?? generateVaultId(),
      teamId: data.teamId,
      dealId: data.dealId,
      title: data.title,
      status: data.status,
      storageTier: data.storageTier,
      wormSealed: data.wormSealed,
      wormRetentionUntil: new Date(data.wormRetentionUntil),
      closingBinderDigest: data.closingBinderDigest,
      covenantsJson: data.covenantsJson.map((item) => ({ ...item })),
      earnoutMilestonesJson: data.earnoutMilestonesJson.map((item) => ({
        ...item,
        dependsOn: [...item.dependsOn],
      })),
      idempotencyKey: data.idempotencyKey,
      version: data.version,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.vaults.set(record.id, record);
    return this.cloneVault(record);
  }

  async updateOptimistic(
    data: UpdateVaultRecordData,
  ): Promise<PostCloseVaultRecord | null> {
    const existing = this.vaults.get(data.id);
    if (
      !existing ||
      existing.teamId !== data.teamId ||
      existing.deletedAt !== null ||
      existing.version !== data.expectedVersion
    ) {
      return null;
    }
    const updated: PostCloseVaultRecord = {
      ...existing,
      title: data.title ?? existing.title,
      status: data.status ?? existing.status,
      storageTier: data.storageTier ?? existing.storageTier,
      wormSealed: data.wormSealed ?? existing.wormSealed,
      wormRetentionUntil: data.wormRetentionUntil
        ? new Date(data.wormRetentionUntil)
        : new Date(existing.wormRetentionUntil),
      closingBinderDigest:
        data.closingBinderDigest ?? existing.closingBinderDigest,
      covenantsJson: data.covenantsJson
        ? data.covenantsJson.map((item) => ({ ...item }))
        : existing.covenantsJson,
      earnoutMilestonesJson: data.earnoutMilestonesJson
        ? data.earnoutMilestonesJson.map((item) => ({
            ...item,
            dependsOn: [...item.dependsOn],
          }))
        : existing.earnoutMilestonesJson,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.vaults.set(updated.id, updated);
    return this.cloneVault(updated);
  }

  async deleteCascading(
    teamId: string,
    id: string,
    expectedVersion: number,
  ): Promise<boolean> {
    const existing = this.vaults.get(id);
    if (
      !existing ||
      existing.teamId !== teamId ||
      existing.deletedAt !== null ||
      existing.version !== expectedVersion
    ) {
      return false;
    }
    this.vaults.delete(id);
    for (const [eventId, event] of this.events.entries()) {
      if (event.teamId === teamId && event.vaultId === id) {
        this.events.delete(eventId);
      }
    }
    return true;
  }

  async appendUsageEvent(
    data: CreateUsageEventData,
  ): Promise<PostCloseUsageEventRecord> {
    for (const event of this.events.values()) {
      if (
        event.teamId === data.teamId &&
        event.idempotencyKey === data.idempotencyKey
      ) {
        return this.cloneEvent(event);
      }
    }
    const created: PostCloseUsageEventRecord = {
      id: generateEventId(),
      teamId: data.teamId,
      vaultId: data.vaultId,
      actorId: data.actorId,
      eventType: data.eventType,
      units: data.units,
      idempotencyKey: data.idempotencyKey,
      eventHash: data.eventHash,
      metadataJson: { ...data.metadataJson },
      createdAt: new Date(),
    };
    this.events.set(created.id, created);
    return this.cloneEvent(created);
  }

  async listUsageEvents(
    teamId: string,
    vaultId?: string,
  ): Promise<PostCloseUsageEventRecord[]> {
    const rows: PostCloseUsageEventRecord[] = [];
    for (const event of this.events.values()) {
      if (event.teamId !== teamId) continue;
      if (vaultId !== undefined && event.vaultId !== vaultId) continue;
      rows.push(this.cloneEvent(event));
    }
    rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return rows;
  }
}
