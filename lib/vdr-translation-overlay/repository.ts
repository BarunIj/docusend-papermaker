import type {
  GlossaryLockConfig,
  ListOverlaysFilter,
  OverlayStatus,
  VdrTranslationOverlayPayload,
  VdrTranslationOverlayRecord,
} from "./types";

export interface RepositoryCreateData {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  targetLocale: string;
  glossaryLockJson: GlossaryLockConfig;
  unofficialBanner: boolean;
  status: OverlayStatus;
  version: number;
  auditChecksum: string;
  payloadJson: VdrTranslationOverlayPayload;
  createdByUserId: string;
}

export interface RepositoryUpdateData {
  id: string;
  teamId: string;
  expectedVersion: number;
  status: OverlayStatus;
  glossaryLockJson?: GlossaryLockConfig;
  unofficialBanner: boolean;
  auditChecksum: string;
  payloadJson: VdrTranslationOverlayPayload;
}

export interface VdrTranslationOverlayRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrTranslationOverlayRecord | null>;
  findById(
    teamId: string,
    id: string,
  ): Promise<VdrTranslationOverlayRecord | null>;
  list(filter: ListOverlaysFilter): Promise<VdrTranslationOverlayRecord[]>;
  create(data: RepositoryCreateData): Promise<VdrTranslationOverlayRecord>;
  updateWithOptimisticLock(
    data: RepositoryUpdateData,
  ): Promise<VdrTranslationOverlayRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

function mapPrismaRow(
  row: Record<string, unknown>,
): VdrTranslationOverlayRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    idempotencyKey: String(row.idempotencyKey),
    documentId: String(row.documentId),
    targetLocale: String(row.targetLocale),
    glossaryLockJson: row.glossaryLockJson as GlossaryLockConfig,
    unofficialBanner: Boolean(row.unofficialBanner),
    status: String(row.status) as OverlayStatus,
    version: Number(row.version),
    auditChecksum: String(row.auditChecksum),
    payloadJson: row.payloadJson as VdrTranslationOverlayPayload,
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

export class PrismaVdrTranslationOverlayRepository implements VdrTranslationOverlayRepository {
  private async getDelegate() {
    const { default: prisma } = await import("@/lib/prisma");
    return (
      prisma as unknown as {
        vdrTranslationOverlay: {
          findUnique: (
            args: Record<string, unknown>,
          ) => Promise<Record<string, unknown> | null>;
          findFirst: (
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
    ).vdrTranslationOverlay;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrTranslationOverlayRecord | null> {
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

  async findById(
    teamId: string,
    id: string,
  ): Promise<VdrTranslationOverlayRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? mapPrismaRow(row) : null;
  }

  async list(
    filter: ListOverlaysFilter,
  ): Promise<VdrTranslationOverlayRecord[]> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = { teamId: filter.teamId };
    if (filter.documentId) where.documentId = filter.documentId;
    if (filter.targetLocale) where.targetLocale = filter.targetLocale;
    if (filter.status) where.status = filter.status;

    const rows = await delegate.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      take: filter.limit ?? 50,
    });
    return rows.map(mapPrismaRow);
  }

  async create(
    data: RepositoryCreateData,
  ): Promise<VdrTranslationOverlayRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        documentId: data.documentId,
        targetLocale: data.targetLocale,
        glossaryLockJson: data.glossaryLockJson as unknown as Record<
          string,
          unknown
        >,
        unofficialBanner: data.unofficialBanner,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as unknown as Record<string, unknown>,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapPrismaRow(row);
  }

  async updateWithOptimisticLock(
    data: RepositoryUpdateData,
  ): Promise<VdrTranslationOverlayRecord | null> {
    const delegate = await this.getDelegate();
    const updateData: Record<string, unknown> = {
      status: data.status,
      unofficialBanner: data.unofficialBanner,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson as unknown as Record<string, unknown>,
      version: { increment: 1 },
    };
    if (data.glossaryLockJson !== undefined) {
      updateData.glossaryLockJson = data.glossaryLockJson as unknown as Record<
        string,
        unknown
      >;
    }

    const result = await delegate.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: updateData,
    });

    if (result.count === 0) {
      return null;
    }

    return this.findById(data.teamId, data.id);
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const delegate = await this.getDelegate();
    const result = await delegate.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
