import type {
  ChineseWallPolicyPayload,
  ChineseWallPolicyRecord,
  ChineseWallStatus,
  IsolatedGroup,
} from "./types";

export interface CreatePolicyData {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  wallGroupKeyHash: string;
  isolatedGroupsJson: IsolatedGroup[];
  cleanTeamOnly: boolean;
  status: ChineseWallStatus;
  version: number;
  auditChecksum: string;
  payloadJson: ChineseWallPolicyPayload;
  createdByUserId: string;
}

export interface UpdatePolicyData {
  wallGroupKeyHash?: string;
  isolatedGroupsJson?: IsolatedGroup[];
  cleanTeamOnly?: boolean;
  status?: ChineseWallStatus;
  version: number;
  auditChecksum: string;
  payloadJson: ChineseWallPolicyPayload;
}

export interface ListPoliciesFilter {
  teamId: string;
  dataroomId?: string;
  status?: ChineseWallStatus;
}

export interface ChineseWallPolicyRepository {
  findById(id: string): Promise<ChineseWallPolicyRecord | null>;
  findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ChineseWallPolicyRecord | null>;
  list(filter: ListPoliciesFilter): Promise<ChineseWallPolicyRecord[]>;
  create(data: CreatePolicyData): Promise<ChineseWallPolicyRecord>;
  updateIfVersionMatches(
    id: string,
    teamId: string,
    expectedVersion: number,
    data: UpdatePolicyData,
  ): Promise<ChineseWallPolicyRecord | null>;
  delete(id: string, teamId: string): Promise<boolean>;
}

function mapPrismaRow(row: Record<string, unknown>): ChineseWallPolicyRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    idempotencyKey: String(row.idempotencyKey),
    dataroomId: String(row.dataroomId),
    wallGroupKeyHash: String(row.wallGroupKeyHash),
    isolatedGroupsJson: (row.isolatedGroupsJson ?? []) as IsolatedGroup[],
    cleanTeamOnly: Boolean(row.cleanTeamOnly),
    status: String(row.status) as ChineseWallStatus,
    version: Number(row.version),
    auditChecksum: String(row.auditChecksum),
    payloadJson: (row.payloadJson ?? {
      featureId: "R35-F56",
    }) as ChineseWallPolicyPayload,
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

export class PrismaChineseWallPolicyRepository implements ChineseWallPolicyRepository {
  private async getDelegate() {
    const { default: prisma } = await import("@/lib/prisma");
    return (
      prisma as unknown as {
        chineseWallPolicy: {
          findUnique: (
            args: Record<string, unknown>,
          ) => Promise<Record<string, unknown> | null>;
          findMany: (
            args: Record<string, unknown>,
          ) => Promise<Array<Record<string, unknown>>>;
          create: (
            args: Record<string, unknown>,
          ) => Promise<Record<string, unknown>>;
          updateMany: (
            args: Record<string, unknown>,
          ) => Promise<{ count: number }>;
          deleteMany: (
            args: Record<string, unknown>,
          ) => Promise<{ count: number }>;
        };
      }
    ).chineseWallPolicy;
  }

  async findById(id: string): Promise<ChineseWallPolicyRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({ where: { id } });
    return row ? mapPrismaRow(row) : null;
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ChineseWallPolicyRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapPrismaRow(row) : null;
  }

  async list(filter: ListPoliciesFilter): Promise<ChineseWallPolicyRecord[]> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = { teamId: filter.teamId };
    if (filter.dataroomId) where.dataroomId = filter.dataroomId;
    if (filter.status) where.status = filter.status;
    const rows = await delegate.findMany({
      where,
      orderBy: { updatedAt: "desc" },
    });
    return rows.map(mapPrismaRow);
  }

  async create(data: CreatePolicyData): Promise<ChineseWallPolicyRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        dataroomId: data.dataroomId,
        wallGroupKeyHash: data.wallGroupKeyHash,
        isolatedGroupsJson: data.isolatedGroupsJson,
        cleanTeamOnly: data.cleanTeamOnly,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapPrismaRow(row);
  }

  async updateIfVersionMatches(
    id: string,
    teamId: string,
    expectedVersion: number,
    data: UpdatePolicyData,
  ): Promise<ChineseWallPolicyRecord | null> {
    const delegate = await this.getDelegate();
    const result = await delegate.updateMany({
      where: {
        id,
        teamId,
        version: expectedVersion,
      },
      data: {
        ...(data.wallGroupKeyHash !== undefined
          ? { wallGroupKeyHash: data.wallGroupKeyHash }
          : {}),
        ...(data.isolatedGroupsJson !== undefined
          ? { isolatedGroupsJson: data.isolatedGroupsJson }
          : {}),
        ...(data.cleanTeamOnly !== undefined
          ? { cleanTeamOnly: data.cleanTeamOnly }
          : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
      },
    });
    if (result.count === 0) {
      return null;
    }
    const updated = await delegate.findUnique({ where: { id } });
    return updated ? mapPrismaRow(updated) : null;
  }

  async delete(id: string, teamId: string): Promise<boolean> {
    const delegate = await this.getDelegate();
    const result = await delegate.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
