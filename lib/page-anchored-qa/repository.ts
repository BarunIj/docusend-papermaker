import type {
  ListQaThreadsQuery,
  QaThreadRecord,
  QaThreadStatus,
} from "./types";

export interface CreateQaThreadRepoData {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  bidderGroupId: string;
  pageNumber: number;
  anchorJson: Record<string, unknown>;
  questionText: string;
  status: QaThreadStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateQaThreadRepoData {
  id: string;
  teamId: string;
  expectedVersion: number;
  status: QaThreadStatus;
  questionText: string;
  anchorJson: Record<string, unknown>;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface PageAnchoredQaRepository {
  findById(teamId: string, id: string): Promise<QaThreadRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<QaThreadRecord | null>;
  list(query: ListQaThreadsQuery): Promise<QaThreadRecord[]>;
  create(data: CreateQaThreadRepoData): Promise<QaThreadRecord>;
  updateOptimistic(
    data: UpdateQaThreadRepoData,
  ): Promise<QaThreadRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

type RawPrismaQaRow = {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  bidderGroupId: string;
  pageNumber: number;
  anchorJson: unknown;
  questionText: string;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
};

function toRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function mapRow(row: RawPrismaQaRow): QaThreadRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    documentId: row.documentId,
    bidderGroupId: row.bidderGroupId,
    pageNumber: row.pageNumber,
    anchorJson: toRecord(row.anchorJson),
    questionText: row.questionText,
    status: row.status as QaThreadStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: toRecord(row.payloadJson),
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaPageAnchoredQaRepository implements PageAnchoredQaRepository {
  async findById(teamId: string, id: string): Promise<QaThreadRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.pageAnchoredQaThread.findFirst({
      where: { id, teamId },
    });
    return row ? mapRow(row as RawPrismaQaRow) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<QaThreadRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.pageAnchoredQaThread.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? mapRow(row as RawPrismaQaRow) : null;
  }

  async list(query: ListQaThreadsQuery): Promise<QaThreadRecord[]> {
    const { default: prisma } = await import("@/lib/prisma");
    const where: Record<string, unknown> = { teamId: query.teamId };
    if (query.documentId) where.documentId = query.documentId;
    if (query.bidderGroupId) where.bidderGroupId = query.bidderGroupId;
    if (query.pageNumber !== undefined) where.pageNumber = query.pageNumber;
    if (query.status) where.status = query.status;

    const rows = await prisma.pageAnchoredQaThread.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: query.limit ?? 50,
    });
    return (rows as RawPrismaQaRow[]).map(mapRow);
  }

  async create(data: CreateQaThreadRepoData): Promise<QaThreadRecord> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.pageAnchoredQaThread.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        documentId: data.documentId,
        bidderGroupId: data.bidderGroupId,
        pageNumber: data.pageNumber,
        anchorJson: data.anchorJson as never,
        questionText: data.questionText,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as never,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRow(row as RawPrismaQaRow);
  }

  async updateOptimistic(
    data: UpdateQaThreadRepoData,
  ): Promise<QaThreadRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const updated = await prisma.pageAnchoredQaThread.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: {
        status: data.status,
        questionText: data.questionText,
        anchorJson: data.anchorJson as never,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as never,
        version: data.expectedVersion + 1,
      },
    });
    if (updated.count === 0) {
      return null;
    }
    const row = await prisma.pageAnchoredQaThread.findFirst({
      where: { id: data.id, teamId: data.teamId },
    });
    return row ? mapRow(row as RawPrismaQaRow) : null;
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const { default: prisma } = await import("@/lib/prisma");
    const deleted = await prisma.pageAnchoredQaThread.deleteMany({
      where: { id, teamId },
    });
    return deleted.count > 0;
  }
}
