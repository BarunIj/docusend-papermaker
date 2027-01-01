import type {
  IndexBatchStatus,
  ListIndexBatchesInput,
  NumberedIndexTree,
  SmartFolderIndexBatchRecord,
} from "./types";

export interface SmartFolderIndexBatchCreateData {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  fileCount: number;
  numberedTreeJson: NumberedIndexTree;
  processingSecs: number;
  status: IndexBatchStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface SmartFolderIndexBatchUpdateData {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: IndexBatchStatus;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface SmartFolderIndexerRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<SmartFolderIndexBatchRecord | null>;
  findById(
    teamId: string,
    id: string,
  ): Promise<SmartFolderIndexBatchRecord | null>;
  list(params: ListIndexBatchesInput): Promise<SmartFolderIndexBatchRecord[]>;
  create(
    data: SmartFolderIndexBatchCreateData,
  ): Promise<SmartFolderIndexBatchRecord>;
  updateWithOptimisticLock(
    data: SmartFolderIndexBatchUpdateData,
  ): Promise<SmartFolderIndexBatchRecord | null>;
  delete(teamId: string, id: string): Promise<boolean>;
}

function toRecord(row: {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  fileCount: number;
  numberedTreeJson: unknown;
  processingSecs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}): SmartFolderIndexBatchRecord {
  return {
    ...row,
    status: row.status as IndexBatchStatus,
    numberedTreeJson: row.numberedTreeJson as NumberedIndexTree,
    payloadJson: (row.payloadJson ?? {}) as Record<string, unknown>,
  };
}

export class PrismaSmartFolderIndexerRepository implements SmartFolderIndexerRepository {
  private async getClient() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<SmartFolderIndexBatchRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.smartFolderIndexBatch.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? toRecord(row) : null;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<SmartFolderIndexBatchRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.smartFolderIndexBatch.findFirst({
      where: { id, teamId },
    });
    return row ? toRecord(row) : null;
  }

  async list(
    params: ListIndexBatchesInput,
  ): Promise<SmartFolderIndexBatchRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.smartFolderIndexBatch.findMany({
      where: {
        teamId: params.teamId,
        ...(params.dataroomId ? { dataroomId: params.dataroomId } : {}),
        ...(params.status ? { status: params.status } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
    return rows.map(toRecord);
  }

  async create(
    data: SmartFolderIndexBatchCreateData,
  ): Promise<SmartFolderIndexBatchRecord> {
    const prisma = await this.getClient();
    const row = await prisma.smartFolderIndexBatch.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        dataroomId: data.dataroomId,
        fileCount: data.fileCount,
        numberedTreeJson: data.numberedTreeJson as unknown as object,
        processingSecs: data.processingSecs,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as unknown as object,
        createdByUserId: data.createdByUserId,
      },
    });
    return toRecord(row);
  }

  async updateWithOptimisticLock(
    data: SmartFolderIndexBatchUpdateData,
  ): Promise<SmartFolderIndexBatchRecord | null> {
    const prisma = await this.getClient();
    const updated = await prisma.smartFolderIndexBatch.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: {
        status: data.status,
        version: { increment: 1 },
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as unknown as object,
      },
    });
    if (updated.count === 0) {
      return null;
    }
    const row = await prisma.smartFolderIndexBatch.findFirst({
      where: { id: data.id, teamId: data.teamId },
    });
    return row ? toRecord(row) : null;
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getClient();
    const deleted = await prisma.smartFolderIndexBatch.deleteMany({
      where: { id, teamId },
    });
    return deleted.count > 0;
  }
}
