import { randomUUID } from "node:crypto";

import type {
  SearchCheckpointPayload,
  SearchCheckpointStatus,
  SearchSyncCheckpointRecord,
} from "./types";

export interface CreateCheckpointRepoInput {
  teamId: string;
  idempotencyKey: string;
  indexName: string;
  cursorToken: string;
  indexedDocCount: number;
  status: SearchCheckpointStatus;
  version: number;
  auditChecksum: string;
  payloadJson: SearchCheckpointPayload;
  createdByUserId: string;
}

export interface UpdateCheckpointRepoInput {
  cursorToken: string;
  indexedDocCount: number;
  status: SearchCheckpointStatus;
  version: number;
  auditChecksum: string;
  payloadJson: SearchCheckpointPayload;
}

export interface HybridSearchRepository {
  findById(
    teamId: string,
    id: string,
  ): Promise<SearchSyncCheckpointRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<SearchSyncCheckpointRecord | null>;
  listByTeam(
    teamId: string,
    indexName?: string,
  ): Promise<SearchSyncCheckpointRecord[]>;
  create(data: CreateCheckpointRepoInput): Promise<SearchSyncCheckpointRecord>;
  updateOptimistic(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateCheckpointRepoInput,
  ): Promise<SearchSyncCheckpointRecord | null>;
  delete(teamId: string, id: string): Promise<boolean>;
}

export interface PrismaSearchSyncCheckpointRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  indexName: string;
  cursorToken: string;
  indexedDocCount: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PrismaSearchSyncCheckpointDelegate {
  findFirst(args: {
    where: Record<string, unknown>;
  }): Promise<PrismaSearchSyncCheckpointRow | null>;
  findUnique(args: {
    where: {
      teamId_idempotencyKey: {
        teamId: string;
        idempotencyKey: string;
      };
    };
  }): Promise<PrismaSearchSyncCheckpointRow | null>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy: Record<string, "asc" | "desc">;
  }): Promise<PrismaSearchSyncCheckpointRow[]>;
  create(args: {
    data: Record<string, unknown>;
  }): Promise<PrismaSearchSyncCheckpointRow>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface PrismaClientWithSearchCheckpoint {
  searchSyncCheckpoint: PrismaSearchSyncCheckpointDelegate;
}

function mapRowToRecord(
  row: PrismaSearchSyncCheckpointRow,
): SearchSyncCheckpointRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    indexName: row.indexName,
    cursorToken: row.cursorToken,
    indexedDocCount: row.indexedDocCount,
    status: row.status as SearchCheckpointStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: row.payloadJson as SearchCheckpointPayload,
    createdByUserId: row.createdByUserId,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
    updatedAt:
      row.updatedAt instanceof Date ? row.updatedAt : new Date(row.updatedAt),
  };
}

export class PrismaHybridSearchRepository implements HybridSearchRepository {
  private prismaClient: PrismaClientWithSearchCheckpoint | null;

  constructor(prismaClient?: PrismaClientWithSearchCheckpoint) {
    this.prismaClient = prismaClient ?? null;
  }

  private async getPrisma(): Promise<PrismaClientWithSearchCheckpoint> {
    if (!this.prismaClient) {
      const mod = await import("@/lib/prisma");
      this.prismaClient =
        mod.default as unknown as PrismaClientWithSearchCheckpoint;
    }
    return this.prismaClient;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<SearchSyncCheckpointRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.searchSyncCheckpoint.findFirst({
      where: { teamId, id },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<SearchSyncCheckpointRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.searchSyncCheckpoint.findUnique({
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
    teamId: string,
    indexName?: string,
  ): Promise<SearchSyncCheckpointRecord[]> {
    const prisma = await this.getPrisma();
    const where: Record<string, unknown> = { teamId };
    if (indexName) {
      where.indexName = indexName;
    }
    const rows = await prisma.searchSyncCheckpoint.findMany({
      where,
      orderBy: { updatedAt: "desc" },
    });
    return rows.map(mapRowToRecord);
  }

  async create(
    data: CreateCheckpointRepoInput,
  ): Promise<SearchSyncCheckpointRecord> {
    const prisma = await this.getPrisma();
    const row = await prisma.searchSyncCheckpoint.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        indexName: data.indexName,
        cursorToken: data.cursorToken,
        indexedDocCount: data.indexedDocCount,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRowToRecord(row);
  }

  async updateOptimistic(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateCheckpointRepoInput,
  ): Promise<SearchSyncCheckpointRecord | null> {
    const prisma = await this.getPrisma();
    const updated = await prisma.searchSyncCheckpoint.updateMany({
      where: {
        teamId,
        id,
        version: expectedVersion,
      },
      data: {
        cursorToken: data.cursorToken,
        indexedDocCount: data.indexedDocCount,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
      },
    });

    if (updated.count === 0) {
      return null;
    }

    return this.findById(teamId, id);
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getPrisma();
    const deleted = await prisma.searchSyncCheckpoint.deleteMany({
      where: { teamId, id },
    });
    return deleted.count > 0;
  }
}

export class InMemoryHybridSearchRepository implements HybridSearchRepository {
  private readonly records = new Map<string, SearchSyncCheckpointRecord>();

  async findById(
    teamId: string,
    id: string,
  ): Promise<SearchSyncCheckpointRecord | null> {
    const record = this.records.get(id);
    if (!record || record.teamId !== teamId) {
      return null;
    }
    return structuredClone(record);
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<SearchSyncCheckpointRecord | null> {
    for (const record of Array.from(this.records.values())) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey
      ) {
        return structuredClone(record);
      }
    }
    return null;
  }

  async listByTeam(
    teamId: string,
    indexName?: string,
  ): Promise<SearchSyncCheckpointRecord[]> {
    const matches: SearchSyncCheckpointRecord[] = [];
    for (const record of Array.from(this.records.values())) {
      if (record.teamId !== teamId) continue;
      if (indexName && record.indexName !== indexName) continue;
      matches.push(structuredClone(record));
    }
    return matches.sort(
      (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
    );
  }

  async create(
    data: CreateCheckpointRepoInput,
  ): Promise<SearchSyncCheckpointRecord> {
    const now = new Date();
    const record: SearchSyncCheckpointRecord = {
      id: `chk_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      indexName: data.indexName,
      cursorToken: data.cursorToken,
      indexedDocCount: data.indexedDocCount,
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

  async updateOptimistic(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateCheckpointRepoInput,
  ): Promise<SearchSyncCheckpointRecord | null> {
    const existing = this.records.get(id);
    if (
      !existing ||
      existing.teamId !== teamId ||
      existing.version !== expectedVersion
    ) {
      return null;
    }
    const updated: SearchSyncCheckpointRecord = {
      ...existing,
      cursorToken: data.cursorToken,
      indexedDocCount: data.indexedDocCount,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: structuredClone(data.payloadJson),
      updatedAt: new Date(),
    };
    this.records.set(id, updated);
    return structuredClone(updated);
  }

  async delete(teamId: string, id: string): Promise<boolean> {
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
