import { randomUUID } from "node:crypto";

import type {
  CiQualitySnapshotRecord,
  CiQualityStatus,
  ListCiQualitySnapshotsFilter,
} from "./types";

export interface CreateCiQualitySnapshotRepoData {
  teamId: string;
  idempotencyKey: string;
  suiteName: string;
  passCount: number;
  failCount: number;
  idorFuzzScore: number;
  p95LatencyMs: number;
  status: CiQualityStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateCiQualitySnapshotRepoData {
  teamId: string;
  id: string;
  expectedVersion: number;
  suiteName: string;
  passCount: number;
  failCount: number;
  idorFuzzScore: number;
  p95LatencyMs: number;
  status: CiQualityStatus;
  nextVersion: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface CiQualityRepository {
  findById(teamId: string, id: string): Promise<CiQualitySnapshotRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CiQualitySnapshotRecord | null>;
  listByTeam(
    filter: ListCiQualitySnapshotsFilter,
  ): Promise<CiQualitySnapshotRecord[]>;
  create(
    data: CreateCiQualitySnapshotRepoData,
  ): Promise<CiQualitySnapshotRecord>;
  updateWithVersion(
    data: UpdateCiQualitySnapshotRepoData,
  ): Promise<CiQualitySnapshotRecord | null>;
  deleteById(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean>;
}

export interface PrismaCiQualitySnapshotRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  suiteName: string;
  passCount: number;
  failCount: number;
  idorFuzzScore: number;
  p95LatencyMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface PrismaCiQualityDelegate {
  findFirst(args: {
    where: Record<string, unknown>;
  }): Promise<PrismaCiQualitySnapshotRow | null>;
  findUnique(args: {
    where: Record<string, unknown>;
  }): Promise<PrismaCiQualitySnapshotRow | null>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, "asc" | "desc">;
    take?: number;
  }): Promise<PrismaCiQualitySnapshotRow[]>;
  create(args: {
    data: Record<string, unknown>;
  }): Promise<PrismaCiQualitySnapshotRow>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface PrismaCiQualityClient {
  ciQualitySnapshot: PrismaCiQualityDelegate;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function normalizeStatus(status: string): CiQualityStatus {
  return status.toUpperCase() === "PASSED" ? "PASSED" : "FAILED";
}

function normalizePayloadJson(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function mapPrismaRow(
  row: PrismaCiQualitySnapshotRow,
): CiQualitySnapshotRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    suiteName: row.suiteName,
    passCount: row.passCount,
    failCount: row.failCount,
    idorFuzzScore: row.idorFuzzScore,
    p95LatencyMs: row.p95LatencyMs,
    status: normalizeStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: normalizePayloadJson(row.payloadJson),
    createdByUserId: row.createdByUserId,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };
}

export class PrismaCiQualityRepository implements CiQualityRepository {
  private prismaClient?: PrismaCiQualityClient;

  constructor(prismaClient?: PrismaCiQualityClient) {
    this.prismaClient = prismaClient;
  }

  private async getPrisma(): Promise<PrismaCiQualityClient> {
    if (this.prismaClient) {
      return this.prismaClient;
    }
    const mod = await import("@/lib/prisma");
    this.prismaClient = mod.default as unknown as PrismaCiQualityClient;
    return this.prismaClient;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<CiQualitySnapshotRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.ciQualitySnapshot.findFirst({
      where: { id, teamId },
    });
    return row ? mapPrismaRow(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CiQualitySnapshotRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.ciQualitySnapshot.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapPrismaRow(row) : null;
  }

  async listByTeam(
    filter: ListCiQualitySnapshotsFilter,
  ): Promise<CiQualitySnapshotRecord[]> {
    const prisma = await this.getPrisma();
    const where: Record<string, unknown> = { teamId: filter.teamId };
    if (filter.suiteName) {
      where.suiteName = filter.suiteName;
    }
    if (filter.status) {
      where.status = filter.status;
    }
    const rows = await prisma.ciQualitySnapshot.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filter.limit ?? 50,
    });
    return rows.map(mapPrismaRow);
  }

  async create(
    data: CreateCiQualitySnapshotRepoData,
  ): Promise<CiQualitySnapshotRecord> {
    const prisma = await this.getPrisma();
    const row = await prisma.ciQualitySnapshot.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        suiteName: data.suiteName,
        passCount: data.passCount,
        failCount: data.failCount,
        idorFuzzScore: data.idorFuzzScore,
        p95LatencyMs: data.p95LatencyMs,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapPrismaRow(row);
  }

  async updateWithVersion(
    data: UpdateCiQualitySnapshotRepoData,
  ): Promise<CiQualitySnapshotRecord | null> {
    const prisma = await this.getPrisma();
    const updated = await prisma.ciQualitySnapshot.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: {
        suiteName: data.suiteName,
        passCount: data.passCount,
        failCount: data.failCount,
        idorFuzzScore: data.idorFuzzScore,
        p95LatencyMs: data.p95LatencyMs,
        status: data.status,
        version: data.nextVersion,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
      },
    });
    if (updated.count === 0) {
      return null;
    }
    return this.findById(data.teamId, data.id);
  }

  async deleteById(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean> {
    const prisma = await this.getPrisma();
    const where: Record<string, unknown> = { id, teamId };
    if (expectedVersion !== undefined) {
      where.version = expectedVersion;
    }
    const deleted = await prisma.ciQualitySnapshot.deleteMany({ where });
    return deleted.count > 0;
  }
}

export class InMemoryCiQualityRepository implements CiQualityRepository {
  private readonly records = new Map<string, CiQualitySnapshotRecord>();

  async findById(
    teamId: string,
    id: string,
  ): Promise<CiQualitySnapshotRecord | null> {
    const record = this.records.get(id);
    if (!record || record.teamId !== teamId) {
      return null;
    }
    return structuredClone(record);
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CiQualitySnapshotRecord | null> {
    for (const record of this.records.values()) {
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
    filter: ListCiQualitySnapshotsFilter,
  ): Promise<CiQualitySnapshotRecord[]> {
    const limit = filter.limit ?? 50;
    const matches: CiQualitySnapshotRecord[] = [];
    for (const record of this.records.values()) {
      if (record.teamId !== filter.teamId) continue;
      if (filter.suiteName && record.suiteName !== filter.suiteName) continue;
      if (filter.status && record.status !== filter.status) continue;
      matches.push(structuredClone(record));
    }
    matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return matches.slice(0, limit);
  }

  async create(
    data: CreateCiQualitySnapshotRepoData,
  ): Promise<CiQualitySnapshotRecord> {
    const now = new Date().toISOString();
    const record: CiQualitySnapshotRecord = {
      id: `ciq_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      suiteName: data.suiteName,
      passCount: data.passCount,
      failCount: data.failCount,
      idorFuzzScore: data.idorFuzzScore,
      p95LatencyMs: data.p95LatencyMs,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: structuredClone(data.payloadJson),
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, structuredClone(record));
    return record;
  }

  async updateWithVersion(
    data: UpdateCiQualitySnapshotRepoData,
  ): Promise<CiQualitySnapshotRecord | null> {
    const existing = this.records.get(data.id);
    if (
      !existing ||
      existing.teamId !== data.teamId ||
      existing.version !== data.expectedVersion
    ) {
      return null;
    }
    const updated: CiQualitySnapshotRecord = {
      ...existing,
      suiteName: data.suiteName,
      passCount: data.passCount,
      failCount: data.failCount,
      idorFuzzScore: data.idorFuzzScore,
      p95LatencyMs: data.p95LatencyMs,
      status: data.status,
      version: data.nextVersion,
      auditChecksum: data.auditChecksum,
      payloadJson: structuredClone(data.payloadJson),
      updatedAt: new Date().toISOString(),
    };
    this.records.set(updated.id, structuredClone(updated));
    return updated;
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
