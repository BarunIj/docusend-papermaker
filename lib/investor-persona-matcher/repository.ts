import type {
  InvestorPersonaMatchRecord,
  InvestorPersonaPayload,
  InvestorPersonaStatus,
} from "./types";

export interface RepositoryCreateRecordData {
  teamId: string;
  idempotencyKey: string;
  inviteDomain: string;
  inferredPersona: string;
  thesisScore: number;
  gdprOptOut: boolean;
  status: InvestorPersonaStatus;
  version: number;
  auditChecksum: string;
  payloadJson: InvestorPersonaPayload;
  createdByUserId: string;
}

export interface RepositoryUpdateRecordData {
  inferredPersona: string;
  thesisScore: number;
  gdprOptOut: boolean;
  status: InvestorPersonaStatus;
  version: number;
  auditChecksum: string;
  payloadJson: InvestorPersonaPayload;
}

export interface RepositoryListFilter {
  teamId: string;
  inviteDomain?: string;
  status?: InvestorPersonaStatus;
  limit: number;
}

export interface InvestorPersonaMatcherRepository {
  findById(
    teamId: string,
    id: string,
  ): Promise<InvestorPersonaMatchRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<InvestorPersonaMatchRecord | null>;
  listByTeam(
    filter: RepositoryListFilter,
  ): Promise<InvestorPersonaMatchRecord[]>;
  create(data: RepositoryCreateRecordData): Promise<InvestorPersonaMatchRecord>;
  updateWithVersion(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    data: RepositoryUpdateRecordData;
  }): Promise<InvestorPersonaMatchRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

interface RawPrismaRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  inviteDomain: string;
  inferredPersona: string;
  thesisScore: number;
  gdprOptOut: boolean;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

function toRecord(row: RawPrismaRow): InvestorPersonaMatchRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    inviteDomain: row.inviteDomain,
    inferredPersona: row.inferredPersona,
    thesisScore: row.thesisScore,
    gdprOptOut: row.gdprOptOut,
    status: row.status as InvestorPersonaStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: row.payloadJson as InvestorPersonaPayload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaInvestorPersonaMatcherRepository implements InvestorPersonaMatcherRepository {
  private async getDelegate() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma.investorPersonaMatch;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<InvestorPersonaMatchRecord | null> {
    const model = await this.getDelegate();
    const row = await model.findFirst({
      where: { id, teamId },
    });
    return row ? toRecord(row as unknown as RawPrismaRow) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<InvestorPersonaMatchRecord | null> {
    const model = await this.getDelegate();
    const row = await model.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? toRecord(row as unknown as RawPrismaRow) : null;
  }

  async listByTeam(
    filter: RepositoryListFilter,
  ): Promise<InvestorPersonaMatchRecord[]> {
    const model = await this.getDelegate();
    const rows = await model.findMany({
      where: {
        teamId: filter.teamId,
        ...(filter.inviteDomain ? { inviteDomain: filter.inviteDomain } : {}),
        ...(filter.status ? { status: filter.status } : {}),
      },
      orderBy: { updatedAt: "desc" },
      take: filter.limit,
    });
    return (rows as unknown as RawPrismaRow[]).map(toRecord);
  }

  async create(
    data: RepositoryCreateRecordData,
  ): Promise<InvestorPersonaMatchRecord> {
    const model = await this.getDelegate();
    const row = await model.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        inviteDomain: data.inviteDomain,
        inferredPersona: data.inferredPersona,
        thesisScore: data.thesisScore,
        gdprOptOut: data.gdprOptOut,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as object,
        createdByUserId: data.createdByUserId,
      },
    });
    return toRecord(row as unknown as RawPrismaRow);
  }

  async updateWithVersion(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    data: RepositoryUpdateRecordData;
  }): Promise<InvestorPersonaMatchRecord | null> {
    const model = await this.getDelegate();
    const updated = await model.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: {
        inferredPersona: params.data.inferredPersona,
        thesisScore: params.data.thesisScore,
        gdprOptOut: params.data.gdprOptOut,
        status: params.data.status,
        version: params.data.version,
        auditChecksum: params.data.auditChecksum,
        payloadJson: params.data.payloadJson as object,
      },
    });
    if (updated.count === 0) {
      return null;
    }
    return this.findById(params.teamId, params.id);
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const model = await this.getDelegate();
    const deleted = await model.deleteMany({
      where: { id, teamId },
    });
    return deleted.count > 0;
  }
}
