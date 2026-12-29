import type {
  ForensicWatermarkGridCreateRecordInput,
  ForensicWatermarkGridRecord,
  ForensicWatermarkGridUpdateRecordInput,
  ForensicWatermarkPayload,
  ListForensicWatermarkGridsInput,
  WatermarkGridStatus,
} from "./types";
import { WATERMARK_GRID_STATUSES } from "./types";

export interface ForensicWatermarkGridRepository {
  findById(
    teamId: string,
    id: string,
  ): Promise<ForensicWatermarkGridRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ForensicWatermarkGridRecord | null>;
  list(
    input: ListForensicWatermarkGridsInput,
  ): Promise<ForensicWatermarkGridRecord[]>;
  create(
    input: ForensicWatermarkGridCreateRecordInput,
  ): Promise<ForensicWatermarkGridRecord>;
  updateWithVersion(
    input: ForensicWatermarkGridUpdateRecordInput,
  ): Promise<ForensicWatermarkGridRecord | null>;
  delete(teamId: string, id: string): Promise<boolean>;
}

interface RawPrismaRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  forensicHash: string;
  luminanceAlpha: number;
  gridDensity: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

function normalizeStatus(raw: string): WatermarkGridStatus {
  const upper = raw.toUpperCase();
  if ((WATERMARK_GRID_STATUSES as readonly string[]).includes(upper)) {
    return upper as WatermarkGridStatus;
  }
  return "DEGRADED";
}

function mapRowToRecord(row: RawPrismaRow): ForensicWatermarkGridRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    documentId: row.documentId,
    forensicHash: row.forensicHash,
    luminanceAlpha: row.luminanceAlpha,
    gridDensity: row.gridDensity,
    status: normalizeStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: row.payloadJson as ForensicWatermarkPayload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

interface PrismaDelegateLike {
  findFirst(args: Record<string, unknown>): Promise<RawPrismaRow | null>;
  findUnique(args: Record<string, unknown>): Promise<RawPrismaRow | null>;
  findMany(args: Record<string, unknown>): Promise<RawPrismaRow[]>;
  create(args: Record<string, unknown>): Promise<RawPrismaRow>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
}

export class PrismaForensicWatermarkGridRepository implements ForensicWatermarkGridRepository {
  private async getDelegate(): Promise<PrismaDelegateLike> {
    const { default: prisma } = await import("@/lib/prisma");
    return (prisma as unknown as { forensicWatermarkGrid: PrismaDelegateLike })
      .forensicWatermarkGrid;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<ForensicWatermarkGridRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ForensicWatermarkGridRecord | null> {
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

  async list(
    input: ListForensicWatermarkGridsInput,
  ): Promise<ForensicWatermarkGridRecord[]> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = { teamId: input.teamId };
    if (input.documentId) where.documentId = input.documentId;
    if (input.status) where.status = input.status;
    const rows = await delegate.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: input.limit ?? 50,
    });
    return rows.map(mapRowToRecord);
  }

  async create(
    input: ForensicWatermarkGridCreateRecordInput,
  ): Promise<ForensicWatermarkGridRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        forensicHash: input.forensicHash,
        luminanceAlpha: input.luminanceAlpha,
        gridDensity: input.gridDensity,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
      },
    });
    return mapRowToRecord(row);
  }

  async updateWithVersion(
    input: ForensicWatermarkGridUpdateRecordInput,
  ): Promise<ForensicWatermarkGridRecord | null> {
    const delegate = await this.getDelegate();
    const result = await delegate.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        status: input.status,
        luminanceAlpha: input.luminanceAlpha,
        gridDensity: input.gridDensity,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        version: { increment: 1 },
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(input.teamId, input.id);
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const delegate = await this.getDelegate();
    const result = await delegate.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
