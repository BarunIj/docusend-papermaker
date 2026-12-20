import type {
  MatchedBbox,
  VdrSearchStatus,
  VdrSemanticSearchRecord,
} from "./types";

export interface CreateVdrSemanticSearchRepoData {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  queryText: string;
  matchedBboxJson: MatchedBbox;
  searchLatencyMs: number;
  status: VdrSearchStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateVdrSemanticSearchRepoData {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: VdrSearchStatus;
  searchLatencyMs: number;
  matchedBboxJson: MatchedBbox;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface VdrSemanticSearchRepository {
  findById(teamId: string, id: string): Promise<VdrSemanticSearchRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrSemanticSearchRecord | null>;
  listByTeam(params: {
    teamId: string;
    dataroomId?: string;
    status?: VdrSearchStatus;
    limit?: number;
  }): Promise<VdrSemanticSearchRecord[]>;
  create(
    data: CreateVdrSemanticSearchRepoData,
  ): Promise<VdrSemanticSearchRecord>;
  updateWithOptimisticLock(
    data: UpdateVdrSemanticSearchRepoData,
  ): Promise<VdrSemanticSearchRecord | null>;
  delete(teamId: string, id: string): Promise<boolean>;
}

function mapRowToRecord(row: Record<string, unknown>): VdrSemanticSearchRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    idempotencyKey: String(row.idempotencyKey),
    dataroomId: String(row.dataroomId),
    queryText: String(row.queryText),
    matchedBboxJson: row.matchedBboxJson as MatchedBbox,
    searchLatencyMs: Number(row.searchLatencyMs),
    status: row.status as VdrSearchStatus,
    version: Number(row.version),
    auditChecksum: String(row.auditChecksum),
    payloadJson: (row.payloadJson ?? {}) as Record<string, unknown>,
    createdByUserId: String(row.createdByUserId),
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt
        : new Date(String(row.createdAt)),
    updatedAt:
      row.updatedAt instanceof Date
        ? row.updatedAt
        : new Date(String(row.updatedAt)),
  };
}

export class PrismaVdrSemanticSearchRepository implements VdrSemanticSearchRepository {
  private async getDelegate() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma.vdrSemanticSearchIndex;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<VdrSemanticSearchRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row
      ? mapRowToRecord(row as unknown as Record<string, unknown>)
      : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrSemanticSearchRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row
      ? mapRowToRecord(row as unknown as Record<string, unknown>)
      : null;
  }

  async listByTeam(params: {
    teamId: string;
    dataroomId?: string;
    status?: VdrSearchStatus;
    limit?: number;
  }): Promise<VdrSemanticSearchRecord[]> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.dataroomId) where.dataroomId = params.dataroomId;
    if (params.status) where.status = params.status;

    const rows = await delegate.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit ?? 50,
    });
    return rows.map((row) =>
      mapRowToRecord(row as unknown as Record<string, unknown>),
    );
  }

  async create(
    data: CreateVdrSemanticSearchRepoData,
  ): Promise<VdrSemanticSearchRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        dataroomId: data.dataroomId,
        queryText: data.queryText,
        matchedBboxJson: data.matchedBboxJson as unknown as object,
        searchLatencyMs: data.searchLatencyMs,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as unknown as object,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRowToRecord(row as unknown as Record<string, unknown>);
  }

  async updateWithOptimisticLock(
    data: UpdateVdrSemanticSearchRepoData,
  ): Promise<VdrSemanticSearchRecord | null> {
    const delegate = await this.getDelegate();
    const updated = await delegate.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: {
        status: data.status,
        searchLatencyMs: data.searchLatencyMs,
        matchedBboxJson: data.matchedBboxJson as unknown as object,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as unknown as object,
        version: { increment: 1 },
      },
    });
    if (updated.count === 0) {
      return null;
    }
    return this.findById(data.teamId, data.id);
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const delegate = await this.getDelegate();
    const deleted = await delegate.deleteMany({
      where: { id, teamId },
    });
    return deleted.count > 0;
  }
}
