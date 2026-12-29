import { randomUUID } from "node:crypto";
import type {
  CrdtSnapshotRecord,
  CrdtSnapshotStatus,
  ListCrdtSnapshotsQuery,
} from "./types";

export interface CreateCrdtSnapshotRow {
  id?: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  roomId: string;
  stateVectorHex: string;
  activeEditors: number;
  propagationMs: number;
  status: CrdtSnapshotStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface OptimisticUpdateCrdtSnapshotParams {
  id: string;
  teamId: string;
  expectedVersion: number;
  data: {
    stateVectorHex?: string;
    activeEditors?: number;
    propagationMs?: number;
    status?: CrdtSnapshotStatus;
    auditChecksum: string;
    payloadJson?: Record<string, unknown>;
  };
}

export interface CrdtCollabRepository {
  findById(teamId: string, id: string): Promise<CrdtSnapshotRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CrdtSnapshotRecord | null>;
  list(
    query: ListCrdtSnapshotsQuery,
  ): Promise<{ items: CrdtSnapshotRecord[]; total: number }>;
  create(row: CreateCrdtSnapshotRow): Promise<CrdtSnapshotRecord>;
  updateWithOptimisticLock(
    params: OptimisticUpdateCrdtSnapshotParams,
  ): Promise<CrdtSnapshotRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

interface RawCollabCrdtSnapshotRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  roomId: string;
  stateVectorHex: string;
  activeEditors: number;
  propagationMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface PrismaCollabCrdtSnapshotDelegate {
  findFirst(args: {
    where: Record<string, unknown>;
  }): Promise<RawCollabCrdtSnapshotRow | null>;
  findUnique(args: {
    where: Record<string, unknown>;
  }): Promise<RawCollabCrdtSnapshotRow | null>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, "asc" | "desc">;
    take?: number;
    skip?: number;
  }): Promise<RawCollabCrdtSnapshotRow[]>;
  count(args: { where: Record<string, unknown> }): Promise<number>;
  create(args: {
    data: Record<string, unknown>;
  }): Promise<RawCollabCrdtSnapshotRow>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface PrismaCrdtClientLike {
  collabCrdtSnapshot: PrismaCollabCrdtSnapshotDelegate;
}

const VALID_STATUSES = new Set<CrdtSnapshotStatus>([
  "SYNCED",
  "MERGING",
  "CONFLICT",
  "DEGRADED",
]);

function normalizeStatus(raw: string): CrdtSnapshotStatus {
  const upper = raw.toUpperCase() as CrdtSnapshotStatus;
  return VALID_STATUSES.has(upper) ? upper : "SYNCED";
}

function normalizePayloadJson(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function mapRawRow(row: RawCollabCrdtSnapshotRow): CrdtSnapshotRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    documentId: row.documentId,
    roomId: row.roomId,
    stateVectorHex: row.stateVectorHex,
    activeEditors: row.activeEditors,
    propagationMs: row.propagationMs,
    status: normalizeStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: normalizePayloadJson(row.payloadJson),
    createdByUserId: row.createdByUserId,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
    updatedAt:
      row.updatedAt instanceof Date ? row.updatedAt : new Date(row.updatedAt),
  };
}

export class PrismaCrdtCollabRepository implements CrdtCollabRepository {
  private readonly injectedClient?: PrismaCrdtClientLike;

  constructor(prismaClient?: PrismaCrdtClientLike) {
    this.injectedClient = prismaClient;
  }

  private async getDelegate(): Promise<PrismaCollabCrdtSnapshotDelegate> {
    if (this.injectedClient) {
      return this.injectedClient.collabCrdtSnapshot;
    }
    const { default: prisma } = await import("@/lib/prisma");
    return (prisma as unknown as PrismaCrdtClientLike).collabCrdtSnapshot;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<CrdtSnapshotRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? mapRawRow(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CrdtSnapshotRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapRawRow(row) : null;
  }

  async list(
    query: ListCrdtSnapshotsQuery,
  ): Promise<{ items: CrdtSnapshotRecord[]; total: number }> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = {
      teamId: query.teamId,
    };
    if (query.documentId) {
      where.documentId = query.documentId;
    }
    if (query.roomId) {
      where.roomId = query.roomId;
    }
    if (query.status) {
      where.status = query.status;
    }

    const [rows, total] = await Promise.all([
      delegate.findMany({
        where,
        orderBy: { updatedAt: "desc" },
        take: query.limit ?? 25,
        skip: query.offset ?? 0,
      }),
      delegate.count({ where }),
    ]);

    return {
      items: rows.map(mapRawRow),
      total,
    };
  }

  async create(row: CreateCrdtSnapshotRow): Promise<CrdtSnapshotRecord> {
    const delegate = await this.getDelegate();
    const data: Record<string, unknown> = {
      teamId: row.teamId,
      idempotencyKey: row.idempotencyKey,
      documentId: row.documentId,
      roomId: row.roomId,
      stateVectorHex: row.stateVectorHex,
      activeEditors: row.activeEditors,
      propagationMs: row.propagationMs,
      status: row.status,
      version: row.version,
      auditChecksum: row.auditChecksum,
      payloadJson: row.payloadJson,
      createdByUserId: row.createdByUserId,
    };
    if (row.id) {
      data.id = row.id;
    }
    const created = await delegate.create({ data });
    return mapRawRow(created);
  }

  async updateWithOptimisticLock(
    params: OptimisticUpdateCrdtSnapshotParams,
  ): Promise<CrdtSnapshotRecord | null> {
    const delegate = await this.getDelegate();
    const updateData: Record<string, unknown> = {
      auditChecksum: params.data.auditChecksum,
      version: { increment: 1 },
    };
    if (params.data.stateVectorHex !== undefined) {
      updateData.stateVectorHex = params.data.stateVectorHex;
    }
    if (params.data.activeEditors !== undefined) {
      updateData.activeEditors = params.data.activeEditors;
    }
    if (params.data.propagationMs !== undefined) {
      updateData.propagationMs = params.data.propagationMs;
    }
    if (params.data.status !== undefined) {
      updateData.status = params.data.status;
    }
    if (params.data.payloadJson !== undefined) {
      updateData.payloadJson = params.data.payloadJson;
    }

    const result = await delegate.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: updateData,
    });

    if (result.count === 0) {
      return null;
    }

    const refreshed = await delegate.findFirst({
      where: {
        id: params.id,
        teamId: params.teamId,
      },
    });
    return refreshed ? mapRawRow(refreshed) : null;
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const delegate = await this.getDelegate();
    const result = await delegate.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}

export class InMemoryCrdtCollabRepository implements CrdtCollabRepository {
  private readonly records = new Map<string, CrdtSnapshotRecord>();

  async findById(
    teamId: string,
    id: string,
  ): Promise<CrdtSnapshotRecord | null> {
    const record = this.records.get(id);
    if (!record || record.teamId !== teamId) {
      return null;
    }
    return { ...record, payloadJson: { ...record.payloadJson } };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CrdtSnapshotRecord | null> {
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

  async list(
    query: ListCrdtSnapshotsQuery,
  ): Promise<{ items: CrdtSnapshotRecord[]; total: number }> {
    const filtered: CrdtSnapshotRecord[] = [];
    for (const record of this.records.values()) {
      if (record.teamId !== query.teamId) continue;
      if (query.documentId && record.documentId !== query.documentId) continue;
      if (query.roomId && record.roomId !== query.roomId) continue;
      if (query.status && record.status !== query.status) continue;
      filtered.push({ ...record, payloadJson: { ...record.payloadJson } });
    }
    filtered.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    const offset = query.offset ?? 0;
    const limit = query.limit ?? 25;
    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
    };
  }

  async create(row: CreateCrdtSnapshotRow): Promise<CrdtSnapshotRecord> {
    const duplicate = await this.findByIdempotencyKey(
      row.teamId,
      row.idempotencyKey,
    );
    if (duplicate) {
      const err = new Error(
        "Unique constraint failed on uq_f22_team_idempotency",
      ) as Error & {
        code?: string;
      };
      err.code = "P2002";
      throw err;
    }
    const now = new Date();
    const record: CrdtSnapshotRecord = {
      id: row.id ?? `crdt_${randomUUID()}`,
      teamId: row.teamId,
      idempotencyKey: row.idempotencyKey,
      documentId: row.documentId,
      roomId: row.roomId,
      stateVectorHex: row.stateVectorHex,
      activeEditors: row.activeEditors,
      propagationMs: row.propagationMs,
      status: row.status,
      version: row.version,
      auditChecksum: row.auditChecksum,
      payloadJson: { ...row.payloadJson },
      createdByUserId: row.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record, payloadJson: { ...record.payloadJson } };
  }

  async updateWithOptimisticLock(
    params: OptimisticUpdateCrdtSnapshotParams,
  ): Promise<CrdtSnapshotRecord | null> {
    const existing = this.records.get(params.id);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: CrdtSnapshotRecord = {
      ...existing,
      stateVectorHex: params.data.stateVectorHex ?? existing.stateVectorHex,
      activeEditors: params.data.activeEditors ?? existing.activeEditors,
      propagationMs: params.data.propagationMs ?? existing.propagationMs,
      status: params.data.status ?? existing.status,
      auditChecksum: params.data.auditChecksum,
      payloadJson:
        params.data.payloadJson !== undefined
          ? { ...params.data.payloadJson }
          : { ...existing.payloadJson },
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.records.set(updated.id, updated);
    return { ...updated, payloadJson: { ...updated.payloadJson } };
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const existing = this.records.get(id);
    if (!existing || existing.teamId !== teamId) {
      return false;
    }
    this.records.delete(id);
    return true;
  }

  clear(): void {
    this.records.clear();
  }
}
