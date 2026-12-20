import type {
  HashChainedAuditEntryRecord,
  HashChainedAuditStatus,
  ListHashChainedAuditInput,
} from "./types";

export interface CreateAuditEntryRepoData {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  previousHash: string;
  entryHash: string;
  merkleRoot: string;
  status: HashChainedAuditStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateAuditEntryStatusRepoData {
  id: string;
  teamId: string;
  expectedVersion: number;
  status: HashChainedAuditStatus;
  auditChecksum: string;
}

export interface HashChainedAuditRepository {
  findById(
    id: string,
    teamId: string,
  ): Promise<HashChainedAuditEntryRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<HashChainedAuditEntryRecord | null>;
  listByTeam(
    input: ListHashChainedAuditInput,
  ): Promise<HashChainedAuditEntryRecord[]>;
  listByDataroomChronological(
    teamId: string,
    dataroomId: string,
  ): Promise<HashChainedAuditEntryRecord[]>;
  create(data: CreateAuditEntryRepoData): Promise<HashChainedAuditEntryRecord>;
  updateStatusOptimistic(
    data: UpdateAuditEntryStatusRepoData,
  ): Promise<HashChainedAuditEntryRecord | null>;
  deleteById(id: string, teamId: string): Promise<boolean>;
}

function normalizeRecord(row: {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  previousHash: string;
  entryHash: string;
  merkleRoot: string;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}): HashChainedAuditEntryRecord {
  const payload =
    row.payloadJson &&
    typeof row.payloadJson === "object" &&
    !Array.isArray(row.payloadJson)
      ? (row.payloadJson as Record<string, unknown>)
      : {};
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    dataroomId: row.dataroomId,
    previousHash: row.previousHash,
    entryHash: row.entryHash,
    merkleRoot: row.merkleRoot,
    status: row.status as HashChainedAuditStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaHashChainedAuditRepository implements HashChainedAuditRepository {
  private async getClient() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma;
  }

  async findById(
    id: string,
    teamId: string,
  ): Promise<HashChainedAuditEntryRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.hashChainedAuditEntry.findFirst({
      where: { id, teamId },
    });
    return row ? normalizeRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<HashChainedAuditEntryRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.hashChainedAuditEntry.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? normalizeRecord(row) : null;
  }

  async listByTeam(
    input: ListHashChainedAuditInput,
  ): Promise<HashChainedAuditEntryRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.hashChainedAuditEntry.findMany({
      where: {
        teamId: input.teamId,
        ...(input.dataroomId ? { dataroomId: input.dataroomId } : {}),
        ...(input.status ? { status: input.status } : {}),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: input.limit ?? 100,
    });
    return rows.map(normalizeRecord);
  }

  async listByDataroomChronological(
    teamId: string,
    dataroomId: string,
  ): Promise<HashChainedAuditEntryRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.hashChainedAuditEntry.findMany({
      where: { teamId, dataroomId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map(normalizeRecord);
  }

  async create(
    data: CreateAuditEntryRepoData,
  ): Promise<HashChainedAuditEntryRecord> {
    const prisma = await this.getClient();
    const row = await prisma.hashChainedAuditEntry.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        dataroomId: data.dataroomId,
        previousHash: data.previousHash,
        entryHash: data.entryHash,
        merkleRoot: data.merkleRoot,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as never,
        createdByUserId: data.createdByUserId,
      },
    });
    return normalizeRecord(row);
  }

  async updateStatusOptimistic(
    data: UpdateAuditEntryStatusRepoData,
  ): Promise<HashChainedAuditEntryRecord | null> {
    const prisma = await this.getClient();
    const updated = await prisma.hashChainedAuditEntry.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: {
        status: data.status,
        auditChecksum: data.auditChecksum,
        version: { increment: 1 },
      },
    });
    if (updated.count === 0) {
      return null;
    }
    return this.findById(data.id, data.teamId);
  }

  async deleteById(id: string, teamId: string): Promise<boolean> {
    const prisma = await this.getClient();
    const deleted = await prisma.hashChainedAuditEntry.deleteMany({
      where: { id, teamId },
    });
    return deleted.count > 0;
  }
}
