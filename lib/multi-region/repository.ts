import {
  REGIONAL_SHARD_STATUSES,
  type ListRegionalShardsFilter,
  type RegionalShardRecord,
  type RegionalShardStatus,
} from "./types";

export interface CreateRegionalShardRecordData {
  teamId: string;
  idempotencyKey: string;
  homeRegion: string;
  replicaRegions: string[];
  ttfbP95Ms: number;
  status: RegionalShardStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateRegionalShardRecordData {
  homeRegion: string;
  replicaRegions: string[];
  ttfbP95Ms: number;
  status: RegionalShardStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface MultiRegionRepository {
  findById(teamId: string, id: string): Promise<RegionalShardRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<RegionalShardRecord | null>;
  listByTeam(filter: ListRegionalShardsFilter): Promise<RegionalShardRecord[]>;
  create(data: CreateRegionalShardRecordData): Promise<RegionalShardRecord>;
  updateWithVersion(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    data: UpdateRegionalShardRecordData;
  }): Promise<RegionalShardRecord | null>;
  delete(params: {
    teamId: string;
    id: string;
    expectedVersion?: number;
  }): Promise<boolean>;
}

interface RawRegionalShardRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  homeRegion: string;
  replicaRegions: unknown;
  ttfbP95Ms: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

function toStatus(raw: string): RegionalShardStatus {
  const upper = raw.toUpperCase();
  if ((REGIONAL_SHARD_STATUSES as readonly string[]).includes(upper)) {
    return upper as RegionalShardStatus;
  }
  return "DEGRADED";
}

function mapRowToRecord(row: RawRegionalShardRow): RegionalShardRecord {
  const replicaRegions = Array.isArray(row.replicaRegions)
    ? row.replicaRegions.map((item) => String(item))
    : [];
  const payloadJson =
    row.payloadJson !== null &&
    typeof row.payloadJson === "object" &&
    !Array.isArray(row.payloadJson)
      ? (row.payloadJson as Record<string, unknown>)
      : {};

  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    homeRegion: row.homeRegion,
    replicaRegions,
    ttfbP95Ms: row.ttfbP95Ms,
    status: toStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaMultiRegionRepository implements MultiRegionRepository {
  private async getDelegate() {
    const { default: prisma } = await import("@/lib/prisma");
    return (
      prisma as unknown as {
        regionalShardDirectory: {
          findFirst: (args: unknown) => Promise<RawRegionalShardRow | null>;
          findUnique: (args: unknown) => Promise<RawRegionalShardRow | null>;
          findMany: (args: unknown) => Promise<RawRegionalShardRow[]>;
          create: (args: unknown) => Promise<RawRegionalShardRow>;
          updateMany: (args: unknown) => Promise<{ count: number }>;
          deleteMany: (args: unknown) => Promise<{ count: number }>;
        };
      }
    ).regionalShardDirectory;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<RegionalShardRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<RegionalShardRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async listByTeam(
    filter: ListRegionalShardsFilter,
  ): Promise<RegionalShardRecord[]> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = { teamId: filter.teamId };
    if (filter.homeRegion) {
      where.homeRegion = filter.homeRegion;
    }
    if (filter.status) {
      where.status = filter.status;
    }
    const rows = await delegate.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      take: filter.limit ?? 50,
    });
    return rows.map(mapRowToRecord);
  }

  async create(
    data: CreateRegionalShardRecordData,
  ): Promise<RegionalShardRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        homeRegion: data.homeRegion,
        replicaRegions: data.replicaRegions,
        ttfbP95Ms: data.ttfbP95Ms,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRowToRecord(row);
  }

  async updateWithVersion(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    data: UpdateRegionalShardRecordData;
  }): Promise<RegionalShardRecord | null> {
    const delegate = await this.getDelegate();
    const result = await delegate.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: {
        homeRegion: params.data.homeRegion,
        replicaRegions: params.data.replicaRegions,
        ttfbP95Ms: params.data.ttfbP95Ms,
        status: params.data.status,
        version: params.data.version,
        auditChecksum: params.data.auditChecksum,
        payloadJson: params.data.payloadJson,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(params.teamId, params.id);
  }

  async delete(params: {
    teamId: string;
    id: string;
    expectedVersion?: number;
  }): Promise<boolean> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = {
      id: params.id,
      teamId: params.teamId,
    };
    if (params.expectedVersion !== undefined) {
      where.version = params.expectedVersion;
    }
    const result = await delegate.deleteMany({ where });
    return result.count > 0;
  }
}
