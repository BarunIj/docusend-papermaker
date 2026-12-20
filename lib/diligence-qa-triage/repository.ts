import type {
  DiligenceQaTriageRecord,
  ListDiligenceQaTriageFilter,
  PageCoordinateCitation,
  TriageStatus,
} from "./types";

export interface CreateRepoRecordInput {
  teamId: string;
  idempotencyKey: string;
  bidderGroupId: string;
  questionText: string;
  extractiveAnswer: string;
  citationsJson: PageCoordinateCitation[];
  triageLatencyMins: number;
  status: TriageStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateRepoRecordInput {
  status?: TriageStatus;
  extractiveAnswer?: string;
  citationsJson?: PageCoordinateCitation[];
  triageLatencyMins?: number;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface DiligenceQaTriageRepository {
  findById(id: string, teamId: string): Promise<DiligenceQaTriageRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DiligenceQaTriageRecord | null>;
  list(filter: ListDiligenceQaTriageFilter): Promise<DiligenceQaTriageRecord[]>;
  create(input: CreateRepoRecordInput): Promise<DiligenceQaTriageRecord>;
  updateWithVersion(
    id: string,
    teamId: string,
    expectedVersion: number,
    data: UpdateRepoRecordInput,
  ): Promise<DiligenceQaTriageRecord | null>;
  delete(id: string, teamId: string): Promise<boolean>;
}

function mapPrismaRow(row: {
  id: string;
  teamId: string;
  idempotencyKey: string;
  bidderGroupId: string;
  questionText: string;
  extractiveAnswer: string;
  citationsJson: unknown;
  triageLatencyMins: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}): DiligenceQaTriageRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    bidderGroupId: row.bidderGroupId,
    questionText: row.questionText,
    extractiveAnswer: row.extractiveAnswer,
    citationsJson: Array.isArray(row.citationsJson)
      ? (row.citationsJson as PageCoordinateCitation[])
      : [],
    triageLatencyMins: row.triageLatencyMins,
    status: row.status as TriageStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson:
      row.payloadJson &&
      typeof row.payloadJson === "object" &&
      !Array.isArray(row.payloadJson)
        ? (row.payloadJson as Record<string, unknown>)
        : {},
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaDiligenceQaTriageRepository implements DiligenceQaTriageRepository {
  private async getClient() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma;
  }

  async findById(
    id: string,
    teamId: string,
  ): Promise<DiligenceQaTriageRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.diligenceQaTriage.findFirst({
      where: { id, teamId },
    });
    return row ? mapPrismaRow(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DiligenceQaTriageRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.diligenceQaTriage.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? mapPrismaRow(row) : null;
  }

  async list(
    filter: ListDiligenceQaTriageFilter,
  ): Promise<DiligenceQaTriageRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.diligenceQaTriage.findMany({
      where: {
        teamId: filter.teamId,
        ...(filter.bidderGroupId
          ? { bidderGroupId: filter.bidderGroupId }
          : {}),
        ...(filter.status ? { status: filter.status } : {}),
      },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapPrismaRow);
  }

  async create(input: CreateRepoRecordInput): Promise<DiligenceQaTriageRecord> {
    const prisma = await this.getClient();
    const row = await prisma.diligenceQaTriage.create({
      data: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        bidderGroupId: input.bidderGroupId,
        questionText: input.questionText,
        extractiveAnswer: input.extractiveAnswer,
        citationsJson: input.citationsJson as unknown as object,
        triageLatencyMins: input.triageLatencyMins,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson as unknown as object,
        createdByUserId: input.createdByUserId,
      },
    });
    return mapPrismaRow(row);
  }

  async updateWithVersion(
    id: string,
    teamId: string,
    expectedVersion: number,
    data: UpdateRepoRecordInput,
  ): Promise<DiligenceQaTriageRecord | null> {
    const prisma = await this.getClient();
    const result = await prisma.diligenceQaTriage.updateMany({
      where: { id, teamId, version: expectedVersion },
      data: {
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.extractiveAnswer !== undefined
          ? { extractiveAnswer: data.extractiveAnswer }
          : {}),
        ...(data.citationsJson !== undefined
          ? { citationsJson: data.citationsJson as unknown as object }
          : {}),
        ...(data.triageLatencyMins !== undefined
          ? { triageLatencyMins: data.triageLatencyMins }
          : {}),
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as unknown as object,
      },
    });
    if (result.count === 0) {
      return null;
    }
    const updated = await prisma.diligenceQaTriage.findFirst({
      where: { id, teamId },
    });
    return updated ? mapPrismaRow(updated) : null;
  }

  async delete(id: string, teamId: string): Promise<boolean> {
    const prisma = await this.getClient();
    const result = await prisma.diligenceQaTriage.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
