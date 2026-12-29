import type {
  AssetKind,
  PreviewStatus,
  SandboxedAssetPreviewRecord,
} from "./types";

export interface PreviewListFilters {
  assetId?: string;
  status?: PreviewStatus;
  assetKind?: AssetKind;
}

export interface CreatePreviewRecordData {
  teamId: string;
  idempotencyKey: string;
  assetId: string;
  assetKind: AssetKind;
  sizeBytes: number;
  estimatedLoadMs: number;
  readOnlyWatermark: boolean;
  status: PreviewStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdatePreviewRecordData {
  status: PreviewStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface SandboxedAssetPreviewRepository {
  findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<SandboxedAssetPreviewRecord | null>;
  findByIdForTeam(
    teamId: string,
    id: string,
  ): Promise<SandboxedAssetPreviewRecord | null>;
  listByTeam(
    teamId: string,
    filters?: PreviewListFilters,
  ): Promise<SandboxedAssetPreviewRecord[]>;
  create(data: CreatePreviewRecordData): Promise<SandboxedAssetPreviewRecord>;
  updateIfVersionMatches(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdatePreviewRecordData,
  ): Promise<SandboxedAssetPreviewRecord | null>;
  deleteForTeam(teamId: string, id: string): Promise<boolean>;
}

function mapRow(row: {
  id: string;
  teamId: string;
  idempotencyKey: string;
  assetId: string;
  assetKind: string;
  sizeBytes: number;
  estimatedLoadMs: number;
  readOnlyWatermark: boolean;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}): SandboxedAssetPreviewRecord {
  const payloadJson =
    row.payloadJson &&
    typeof row.payloadJson === "object" &&
    !Array.isArray(row.payloadJson)
      ? (row.payloadJson as Record<string, unknown>)
      : {};
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    assetId: row.assetId,
    assetKind: row.assetKind as AssetKind,
    sizeBytes: row.sizeBytes,
    estimatedLoadMs: row.estimatedLoadMs,
    readOnlyWatermark: row.readOnlyWatermark,
    status: row.status as PreviewStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaSandboxedAssetPreviewRepository implements SandboxedAssetPreviewRepository {
  private async getClient() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma.sandboxedAssetPreview;
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<SandboxedAssetPreviewRecord | null> {
    const client = await this.getClient();
    const row = await client.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapRow(row) : null;
  }

  async findByIdForTeam(
    teamId: string,
    id: string,
  ): Promise<SandboxedAssetPreviewRecord | null> {
    const client = await this.getClient();
    const row = await client.findFirst({
      where: { id, teamId },
    });
    return row ? mapRow(row) : null;
  }

  async listByTeam(
    teamId: string,
    filters?: PreviewListFilters,
  ): Promise<SandboxedAssetPreviewRecord[]> {
    const client = await this.getClient();
    const rows = await client.findMany({
      where: {
        teamId,
        ...(filters?.assetId ? { assetId: filters.assetId } : {}),
        ...(filters?.status ? { status: filters.status } : {}),
        ...(filters?.assetKind ? { assetKind: filters.assetKind } : {}),
      },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapRow);
  }

  async create(
    data: CreatePreviewRecordData,
  ): Promise<SandboxedAssetPreviewRecord> {
    const client = await this.getClient();
    const row = await client.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        assetId: data.assetId,
        assetKind: data.assetKind,
        sizeBytes: data.sizeBytes,
        estimatedLoadMs: data.estimatedLoadMs,
        readOnlyWatermark: data.readOnlyWatermark,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRow(row);
  }

  async updateIfVersionMatches(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdatePreviewRecordData,
  ): Promise<SandboxedAssetPreviewRecord | null> {
    const client = await this.getClient();
    const result = await client.updateMany({
      where: { id, teamId, version: expectedVersion },
      data: {
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
      },
    });
    if (result.count === 0) {
      return null;
    }
    const updated = await client.findFirst({ where: { id, teamId } });
    return updated ? mapRow(updated) : null;
  }

  async deleteForTeam(teamId: string, id: string): Promise<boolean> {
    const client = await this.getClient();
    const result = await client.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
