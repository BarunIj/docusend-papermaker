import type {
  ExcelCellMaskingPolicyRecord,
  ExcelCellMaskingStatus,
} from "./types";

export interface RepositoryCreateParams {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  maskedTabsJson: unknown;
  maskedColumnsJson: unknown;
  stripFormulas: boolean;
  allowRawDownload: boolean;
  status: ExcelCellMaskingStatus;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
}

export interface RepositoryUpdateParams {
  id: string;
  teamId: string;
  expectedVersion: number;
  status?: ExcelCellMaskingStatus;
  maskedTabsJson?: unknown;
  maskedColumnsJson?: unknown;
  stripFormulas?: boolean;
  allowRawDownload?: boolean;
  auditChecksum: string;
  payloadJson: unknown;
}

export interface RepositoryListParams {
  teamId: string;
  documentId?: string;
  status?: ExcelCellMaskingStatus;
}

export interface ExcelCellMaskingRepository {
  findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ExcelCellMaskingPolicyRecord | null>;
  findByIdAndTeam(
    id: string,
    teamId: string,
  ): Promise<ExcelCellMaskingPolicyRecord | null>;
  listByTeam(
    params: RepositoryListParams,
  ): Promise<ExcelCellMaskingPolicyRecord[]>;
  create(params: RepositoryCreateParams): Promise<ExcelCellMaskingPolicyRecord>;
  updateWithVersion(
    params: RepositoryUpdateParams,
  ): Promise<ExcelCellMaskingPolicyRecord | null>;
  deleteByIdAndTeam(id: string, teamId: string): Promise<boolean>;
}

interface PrismaExcelCellMaskingDelegate {
  findUnique(args: Record<string, unknown>): Promise<unknown>;
  findFirst(args: Record<string, unknown>): Promise<unknown>;
  findMany(args: Record<string, unknown>): Promise<unknown[]>;
  create(args: Record<string, unknown>): Promise<unknown>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
}

function asRecord(row: unknown): ExcelCellMaskingPolicyRecord {
  const r = row as Record<string, unknown>;
  return {
    id: String(r.id),
    teamId: String(r.teamId),
    idempotencyKey: String(r.idempotencyKey),
    documentId: String(r.documentId),
    maskedTabsJson: r.maskedTabsJson,
    maskedColumnsJson: r.maskedColumnsJson,
    stripFormulas: Boolean(r.stripFormulas),
    allowRawDownload: Boolean(r.allowRawDownload),
    status: String(r.status) as ExcelCellMaskingStatus,
    version: Number(r.version),
    auditChecksum: String(r.auditChecksum),
    payloadJson: r.payloadJson,
    createdByUserId: String(r.createdByUserId),
    createdAt:
      r.createdAt instanceof Date ? r.createdAt : new Date(String(r.createdAt)),
    updatedAt:
      r.updatedAt instanceof Date ? r.updatedAt : new Date(String(r.updatedAt)),
  };
}

export class PrismaExcelCellMaskingRepository implements ExcelCellMaskingRepository {
  private async getDelegate(): Promise<PrismaExcelCellMaskingDelegate> {
    const { default: prisma } = await import("@/lib/prisma");
    const delegate = (
      prisma as unknown as {
        excelCellMaskingPolicy?: PrismaExcelCellMaskingDelegate;
      }
    ).excelCellMaskingPolicy;
    if (!delegate) {
      throw new Error(
        "Prisma delegate `excelCellMaskingPolicy` is not available.",
      );
    }
    return delegate;
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ExcelCellMaskingPolicyRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? asRecord(row) : null;
  }

  async findByIdAndTeam(
    id: string,
    teamId: string,
  ): Promise<ExcelCellMaskingPolicyRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? asRecord(row) : null;
  }

  async listByTeam(
    params: RepositoryListParams,
  ): Promise<ExcelCellMaskingPolicyRecord[]> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.documentId) where.documentId = params.documentId;
    if (params.status) where.status = params.status;
    const rows = await delegate.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });
    return rows.map((row) => asRecord(row));
  }

  async create(
    params: RepositoryCreateParams,
  ): Promise<ExcelCellMaskingPolicyRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: params.teamId,
        idempotencyKey: params.idempotencyKey,
        documentId: params.documentId,
        maskedTabsJson: params.maskedTabsJson,
        maskedColumnsJson: params.maskedColumnsJson,
        stripFormulas: params.stripFormulas,
        allowRawDownload: params.allowRawDownload,
        status: params.status,
        version: params.version,
        auditChecksum: params.auditChecksum,
        payloadJson: params.payloadJson,
        createdByUserId: params.createdByUserId,
      },
    });
    return asRecord(row);
  }

  async updateWithVersion(
    params: RepositoryUpdateParams,
  ): Promise<ExcelCellMaskingPolicyRecord | null> {
    const delegate = await this.getDelegate();
    const data: Record<string, unknown> = {
      version: params.expectedVersion + 1,
      auditChecksum: params.auditChecksum,
      payloadJson: params.payloadJson,
    };
    if (params.status !== undefined) data.status = params.status;
    if (params.maskedTabsJson !== undefined) {
      data.maskedTabsJson = params.maskedTabsJson;
    }
    if (params.maskedColumnsJson !== undefined) {
      data.maskedColumnsJson = params.maskedColumnsJson;
    }
    if (params.stripFormulas !== undefined) {
      data.stripFormulas = params.stripFormulas;
    }
    if (params.allowRawDownload !== undefined) {
      data.allowRawDownload = params.allowRawDownload;
    }

    const result = await delegate.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data,
    });
    if (result.count === 0) {
      return null;
    }
    return this.findByIdAndTeam(params.id, params.teamId);
  }

  async deleteByIdAndTeam(id: string, teamId: string): Promise<boolean> {
    const delegate = await this.getDelegate();
    const result = await delegate.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
