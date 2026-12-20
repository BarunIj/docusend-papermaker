import { randomUUID } from "node:crypto";
import type {
  GraphEdge,
  GraphSyncEntityRecord,
  GraphSyncStatus,
  ListGraphSyncEntitiesFilter,
} from "./types";

export interface CreateRepositoryRecordInput {
  teamId: string;
  idempotencyKey: string;
  entityKey: string;
  entityType: string;
  edgesJson: GraphEdge[];
  hopDepth: number;
  queryP95Ms: number;
  status: GraphSyncStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateRepositoryRecordInput {
  entityKey?: string;
  entityType?: string;
  edgesJson?: GraphEdge[];
  hopDepth?: number;
  queryP95Ms?: number;
  status?: GraphSyncStatus;
  auditChecksum: string;
  payloadJson?: Record<string, unknown>;
}

export interface GraphRagRepository {
  findById(teamId: string, id: string): Promise<GraphSyncEntityRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<GraphSyncEntityRecord | null>;
  listByTeam(
    filter: ListGraphSyncEntitiesFilter,
  ): Promise<GraphSyncEntityRecord[]>;
  create(data: CreateRepositoryRecordInput): Promise<GraphSyncEntityRecord>;
  updateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateRepositoryRecordInput,
  ): Promise<GraphSyncEntityRecord | null>;
  delete(teamId: string, id: string): Promise<boolean>;
}

export interface PrismaGraphSyncEntityRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  entityKey: string;
  entityType: string;
  edgesJson: unknown;
  hopDepth: number;
  queryP95Ms: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface PrismaGraphSyncEntityDelegate {
  findFirst(args: {
    where: { id: string; teamId: string };
  }): Promise<PrismaGraphSyncEntityRow | null>;
  findUnique(args: {
    where: {
      teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
    };
  }): Promise<PrismaGraphSyncEntityRow | null>;
  findMany(args: {
    where: {
      teamId: string;
      entityKey?: string;
      status?: string;
    };
    orderBy: { updatedAt: "desc" | "asc" };
    take: number;
  }): Promise<PrismaGraphSyncEntityRow[]>;
  create(args: {
    data: {
      teamId: string;
      idempotencyKey: string;
      entityKey: string;
      entityType: string;
      edgesJson: unknown;
      hopDepth: number;
      queryP95Ms: number;
      status: string;
      version: number;
      auditChecksum: string;
      payloadJson: unknown;
      createdByUserId: string;
    };
  }): Promise<PrismaGraphSyncEntityRow>;
  updateMany(args: {
    where: { id: string; teamId: string; version: number };
    data: {
      entityKey?: string;
      entityType?: string;
      edgesJson?: unknown;
      hopDepth?: number;
      queryP95Ms?: number;
      status?: string;
      auditChecksum: string;
      payloadJson?: unknown;
      version: { increment: 1 };
    };
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: { id: string; teamId: string };
  }): Promise<{ count: number }>;
}

export interface PrismaGraphRagClient {
  graphSyncEntity: PrismaGraphSyncEntityDelegate;
}

function normalizeStatus(raw: string): GraphSyncStatus {
  if (
    raw === "INDEXED" ||
    raw === "ENRICHING" ||
    raw === "STALE" ||
    raw === "DEGRADED"
  ) {
    return raw;
  }
  return "DEGRADED";
}

function normalizeEdges(raw: unknown): GraphEdge[] {
  if (!Array.isArray(raw)) return [];
  const edges: GraphEdge[] = [];
  for (const item of raw) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as Record<string, unknown>).from === "string" &&
      typeof (item as Record<string, unknown>).to === "string" &&
      typeof (item as Record<string, unknown>).relation === "string"
    ) {
      edges.push({
        from: (item as Record<string, unknown>).from as string,
        to: (item as Record<string, unknown>).to as string,
        relation: (item as Record<string, unknown>).relation as string,
      });
    }
  }
  return edges;
}

function normalizePayload(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapRowToRecord(row: PrismaGraphSyncEntityRow): GraphSyncEntityRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    entityKey: row.entityKey,
    entityType: row.entityType,
    edgesJson: normalizeEdges(row.edgesJson),
    hopDepth: row.hopDepth,
    queryP95Ms: row.queryP95Ms,
    status: normalizeStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: normalizePayload(row.payloadJson),
    createdByUserId: row.createdByUserId,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };
}

export class PrismaGraphRagRepository implements GraphRagRepository {
  private readonly loadPrisma: () => Promise<PrismaGraphRagClient>;

  constructor(loadPrisma?: () => Promise<PrismaGraphRagClient>) {
    this.loadPrisma =
      loadPrisma ??
      (async () => {
        const mod = await import("@/lib/prisma");
        return mod.default as unknown as PrismaGraphRagClient;
      });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<GraphSyncEntityRecord | null> {
    const prisma = await this.loadPrisma();
    const row = await prisma.graphSyncEntity.findFirst({
      where: { id, teamId },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<GraphSyncEntityRecord | null> {
    const prisma = await this.loadPrisma();
    const row = await prisma.graphSyncEntity.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async listByTeam(
    filter: ListGraphSyncEntitiesFilter,
  ): Promise<GraphSyncEntityRecord[]> {
    const prisma = await this.loadPrisma();
    const rows = await prisma.graphSyncEntity.findMany({
      where: {
        teamId: filter.teamId,
        ...(filter.entityKey ? { entityKey: filter.entityKey } : {}),
        ...(filter.status ? { status: filter.status } : {}),
      },
      orderBy: { updatedAt: "desc" },
      take: filter.limit ?? 50,
    });
    return rows.map(mapRowToRecord);
  }

  async create(
    data: CreateRepositoryRecordInput,
  ): Promise<GraphSyncEntityRecord> {
    const prisma = await this.loadPrisma();
    const row = await prisma.graphSyncEntity.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        entityKey: data.entityKey,
        entityType: data.entityType,
        edgesJson: data.edgesJson,
        hopDepth: data.hopDepth,
        queryP95Ms: data.queryP95Ms,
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
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateRepositoryRecordInput,
  ): Promise<GraphSyncEntityRecord | null> {
    const prisma = await this.loadPrisma();
    const result = await prisma.graphSyncEntity.updateMany({
      where: { id, teamId, version: expectedVersion },
      data: {
        ...(data.entityKey !== undefined ? { entityKey: data.entityKey } : {}),
        ...(data.entityType !== undefined
          ? { entityType: data.entityType }
          : {}),
        ...(data.edgesJson !== undefined ? { edgesJson: data.edgesJson } : {}),
        ...(data.hopDepth !== undefined ? { hopDepth: data.hopDepth } : {}),
        ...(data.queryP95Ms !== undefined
          ? { queryP95Ms: data.queryP95Ms }
          : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.payloadJson !== undefined
          ? { payloadJson: data.payloadJson }
          : {}),
        auditChecksum: data.auditChecksum,
        version: { increment: 1 },
      },
    });

    if (result.count === 0) {
      return null;
    }

    return this.findById(teamId, id);
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.loadPrisma();
    const result = await prisma.graphSyncEntity.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}

export class InMemoryGraphRagRepository implements GraphRagRepository {
  private readonly records = new Map<string, GraphSyncEntityRecord>();

  async findById(
    teamId: string,
    id: string,
  ): Promise<GraphSyncEntityRecord | null> {
    const found = this.records.get(id);
    if (!found || found.teamId !== teamId) return null;
    return structuredClone(found);
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<GraphSyncEntityRecord | null> {
    for (const rec of this.records.values()) {
      if (rec.teamId === teamId && rec.idempotencyKey === idempotencyKey) {
        return structuredClone(rec);
      }
    }
    return null;
  }

  async listByTeam(
    filter: ListGraphSyncEntitiesFilter,
  ): Promise<GraphSyncEntityRecord[]> {
    const items: GraphSyncEntityRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.teamId !== filter.teamId) continue;
      if (filter.entityKey && rec.entityKey !== filter.entityKey) continue;
      if (filter.status && rec.status !== filter.status) continue;
      items.push(structuredClone(rec));
    }
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return items.slice(0, filter.limit ?? 50);
  }

  async create(
    data: CreateRepositoryRecordInput,
  ): Promise<GraphSyncEntityRecord> {
    for (const rec of this.records.values()) {
      if (
        rec.teamId === data.teamId &&
        rec.idempotencyKey === data.idempotencyKey
      ) {
        const err = new Error(
          "Unique constraint failed on uq_f28_team_idempotency",
        ) as Error & {
          code?: string;
        };
        err.code = "P2002";
        throw err;
      }
    }
    const now = new Date().toISOString();
    const record: GraphSyncEntityRecord = {
      id: `gse_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      entityKey: data.entityKey,
      entityType: data.entityType,
      edgesJson: structuredClone(data.edgesJson),
      hopDepth: data.hopDepth,
      queryP95Ms: data.queryP95Ms,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: structuredClone(data.payloadJson),
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return structuredClone(record);
  }

  async updateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateRepositoryRecordInput,
  ): Promise<GraphSyncEntityRecord | null> {
    const existing = this.records.get(id);
    if (!existing || existing.teamId !== teamId) return null;
    if (existing.version !== expectedVersion) return null;

    const updated: GraphSyncEntityRecord = {
      ...existing,
      entityKey: data.entityKey ?? existing.entityKey,
      entityType: data.entityType ?? existing.entityType,
      edgesJson: data.edgesJson
        ? structuredClone(data.edgesJson)
        : existing.edgesJson,
      hopDepth: data.hopDepth ?? existing.hopDepth,
      queryP95Ms: data.queryP95Ms ?? existing.queryP95Ms,
      status: data.status ?? existing.status,
      payloadJson: data.payloadJson
        ? structuredClone(data.payloadJson)
        : existing.payloadJson,
      auditChecksum: data.auditChecksum,
      version: existing.version + 1,
      updatedAt: new Date().toISOString(),
    };
    this.records.set(id, updated);
    return structuredClone(updated);
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const existing = this.records.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    this.records.delete(id);
    return true;
  }
}
