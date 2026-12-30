import type {
  ListMaReadinessScoresInput,
  MaReadinessScoreRecord,
  MaReadinessStatus,
} from "./types";

export interface CreateRecordPersistenceInput {
  teamId: string;
  idempotencyKey: string;
  sectorTaxonomy: string;
  coveragePct: number;
  missingDocsJson: string[];
  status: MaReadinessStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateRecordPersistenceInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  sectorTaxonomy: string;
  coveragePct: number;
  missingDocsJson: string[];
  status: MaReadinessStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface MaReadinessScorerRepository {
  findById(id: string, teamId: string): Promise<MaReadinessScoreRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<MaReadinessScoreRecord | null>;
  listByTeam(
    input: ListMaReadinessScoresInput,
  ): Promise<MaReadinessScoreRecord[]>;
  create(input: CreateRecordPersistenceInput): Promise<MaReadinessScoreRecord>;
  updateWithVersion(
    input: UpdateRecordPersistenceInput,
  ): Promise<MaReadinessScoreRecord | null>;
  deleteById(id: string, teamId: string): Promise<boolean>;
}

interface RawMaReadinessScoreRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  sectorTaxonomy: string;
  coveragePct: number;
  missingDocsJson: unknown;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

function normalizeStatus(raw: string): MaReadinessStatus {
  if (
    raw === "READY" ||
    raw === "NEEDS_REMEDIATION" ||
    raw === "INCOMPLETE" ||
    raw === "DEGRADED"
  ) {
    return raw;
  }
  return "DEGRADED";
}

function toRecord(row: RawMaReadinessScoreRow): MaReadinessScoreRecord {
  const missingDocs = Array.isArray(row.missingDocsJson)
    ? row.missingDocsJson.filter(
        (item): item is string => typeof item === "string",
      )
    : [];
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
    sectorTaxonomy: row.sectorTaxonomy,
    coveragePct: row.coveragePct,
    missingDocsJson: missingDocs,
    status: normalizeStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

interface PrismaMaReadinessDelegate {
  findFirst(
    args: Record<string, unknown>,
  ): Promise<RawMaReadinessScoreRow | null>;
  findUnique(
    args: Record<string, unknown>,
  ): Promise<RawMaReadinessScoreRow | null>;
  findMany(args: Record<string, unknown>): Promise<RawMaReadinessScoreRow[]>;
  create(args: Record<string, unknown>): Promise<RawMaReadinessScoreRow>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
}

interface PrismaLikeClient {
  maReadinessScore: PrismaMaReadinessDelegate;
}

async function loadPrismaClient(): Promise<PrismaLikeClient> {
  const { default: prisma } = await import("@/lib/prisma");
  return prisma as unknown as PrismaLikeClient;
}

export class PrismaMaReadinessScorerRepository implements MaReadinessScorerRepository {
  private readonly clientLoader: () => Promise<PrismaLikeClient>;

  constructor(clientLoader?: () => Promise<PrismaLikeClient>) {
    this.clientLoader = clientLoader ?? loadPrismaClient;
  }

  async findById(
    id: string,
    teamId: string,
  ): Promise<MaReadinessScoreRecord | null> {
    const prisma = await this.clientLoader();
    const row = await prisma.maReadinessScore.findFirst({
      where: { id, teamId },
    });
    return row ? toRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<MaReadinessScoreRecord | null> {
    const prisma = await this.clientLoader();
    const row = await prisma.maReadinessScore.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? toRecord(row) : null;
  }

  async listByTeam(
    input: ListMaReadinessScoresInput,
  ): Promise<MaReadinessScoreRecord[]> {
    const prisma = await this.clientLoader();
    const where: Record<string, unknown> = { teamId: input.teamId };
    if (input.sectorTaxonomy) {
      where.sectorTaxonomy = input.sectorTaxonomy;
    }
    if (input.status) {
      where.status = input.status;
    }
    const rows = await prisma.maReadinessScore.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: input.limit ?? 50,
    });
    return rows.map((row) => toRecord(row));
  }

  async create(
    input: CreateRecordPersistenceInput,
  ): Promise<MaReadinessScoreRecord> {
    const prisma = await this.clientLoader();
    const row = await prisma.maReadinessScore.create({
      data: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        sectorTaxonomy: input.sectorTaxonomy,
        coveragePct: input.coveragePct,
        missingDocsJson: input.missingDocsJson,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
      },
    });
    return toRecord(row);
  }

  async updateWithVersion(
    input: UpdateRecordPersistenceInput,
  ): Promise<MaReadinessScoreRecord | null> {
    const prisma = await this.clientLoader();
    const result = await prisma.maReadinessScore.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        sectorTaxonomy: input.sectorTaxonomy,
        coveragePct: input.coveragePct,
        missingDocsJson: input.missingDocsJson,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(input.id, input.teamId);
  }

  async deleteById(id: string, teamId: string): Promise<boolean> {
    const prisma = await this.clientLoader();
    const result = await prisma.maReadinessScore.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
