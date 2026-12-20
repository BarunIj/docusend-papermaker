import type {
  BundleStatus,
  I18nOverrideBundleRecord,
  ListI18nBundlesFilter,
  TextDirection,
} from "./types.ts";

export interface RepositoryCreateData {
  teamId: string;
  idempotencyKey: string;
  locale: string;
  direction: TextDirection;
  regionCode: string;
  gzipSizeBytes: number;
  status: BundleStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface RepositoryUpdateData {
  id: string;
  teamId: string;
  expectedVersion: number;
  nextVersion: number;
  status: BundleStatus;
  direction: TextDirection;
  regionCode: string;
  gzipSizeBytes: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface I18nComplianceRepository {
  findById(
    id: string,
    teamId: string,
  ): Promise<I18nOverrideBundleRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<I18nOverrideBundleRecord | null>;
  list(filter: ListI18nBundlesFilter): Promise<I18nOverrideBundleRecord[]>;
  create(data: RepositoryCreateData): Promise<I18nOverrideBundleRecord>;
  updateWithVersion(
    data: RepositoryUpdateData,
  ): Promise<I18nOverrideBundleRecord | null>;
  deleteById(id: string, teamId: string): Promise<boolean>;
}

interface RawPrismaBundle {
  id: string;
  teamId: string;
  idempotencyKey: string;
  locale: string;
  direction: string;
  regionCode: string;
  gzipSizeBytes: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

function mapRow(row: RawPrismaBundle): I18nOverrideBundleRecord {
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
    locale: row.locale,
    direction: row.direction === "RTL" ? "RTL" : "LTR",
    regionCode: row.regionCode,
    gzipSizeBytes: row.gzipSizeBytes,
    status:
      row.status === "DRAFT" ||
      row.status === "ARCHIVED" ||
      row.status === "DEGRADED"
        ? row.status
        : "PUBLISHED",
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaI18nComplianceRepository implements I18nComplianceRepository {
  private async getDelegate() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma.i18nOverrideBundle;
  }

  async findById(
    id: string,
    teamId: string,
  ): Promise<I18nOverrideBundleRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? mapRow(row as RawPrismaBundle) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<I18nOverrideBundleRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapRow(row as RawPrismaBundle) : null;
  }

  async list(
    filter: ListI18nBundlesFilter,
  ): Promise<I18nOverrideBundleRecord[]> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = { teamId: filter.teamId };
    if (filter.locale) where.locale = filter.locale;
    if (filter.status) where.status = filter.status;
    if (filter.regionCode) where.regionCode = filter.regionCode;

    const rows = await delegate.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      take: filter.limit ?? 50,
    });
    return (rows as RawPrismaBundle[]).map(mapRow);
  }

  async create(data: RepositoryCreateData): Promise<I18nOverrideBundleRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        locale: data.locale,
        direction: data.direction,
        regionCode: data.regionCode,
        gzipSizeBytes: data.gzipSizeBytes,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRow(row as RawPrismaBundle);
  }

  async updateWithVersion(
    data: RepositoryUpdateData,
  ): Promise<I18nOverrideBundleRecord | null> {
    const delegate = await this.getDelegate();
    const updated = await delegate.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: {
        version: data.nextVersion,
        status: data.status,
        direction: data.direction,
        regionCode: data.regionCode,
        gzipSizeBytes: data.gzipSizeBytes,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
      },
    });
    if (!updated || updated.count === 0) {
      return null;
    }
    return this.findById(data.id, data.teamId);
  }

  async deleteById(id: string, teamId: string): Promise<boolean> {
    const delegate = await this.getDelegate();
    const deleted = await delegate.deleteMany({
      where: { id, teamId },
    });
    return Boolean(deleted && deleted.count > 0);
  }
}
