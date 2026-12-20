import type { DealVelocityPredictionRecord, DealVelocityStatus } from "./types";

export interface ListPredictionsFilter {
  teamId: string;
  dealId?: string;
  status?: DealVelocityStatus;
  limit?: number;
}

export interface CreatePredictionRecordInput {
  teamId: string;
  idempotencyKey: string;
  dealId: string;
  closeProbabilityPct: number;
  estimatedDaysToClose: number;
  bayesianPriorUsed: boolean;
  status: DealVelocityStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdatePredictionRecordInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  closeProbabilityPct: number;
  estimatedDaysToClose: number;
  bayesianPriorUsed: boolean;
  status: DealVelocityStatus;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface DealVelocityPredictorRepository {
  findById(
    teamId: string,
    id: string,
  ): Promise<DealVelocityPredictionRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealVelocityPredictionRecord | null>;
  list(filter: ListPredictionsFilter): Promise<DealVelocityPredictionRecord[]>;
  create(
    input: CreatePredictionRecordInput,
  ): Promise<DealVelocityPredictionRecord>;
  updateWithOptimisticLock(
    input: UpdatePredictionRecordInput,
  ): Promise<DealVelocityPredictionRecord | null>;
  delete(teamId: string, id: string): Promise<boolean>;
}

interface PrismaPredictionRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dealId: string;
  closeProbabilityPct: number;
  estimatedDaysToClose: number;
  bayesianPriorUsed: boolean;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

function mapRow(row: PrismaPredictionRow): DealVelocityPredictionRecord {
  const statusUpper = row.status.toUpperCase();
  const normalizedStatus: DealVelocityStatus =
    statusUpper === "CLOSED_WON" ||
    statusUpper === "STALLED" ||
    statusUpper === "DEGRADED"
      ? statusUpper
      : "ACTIVE";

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
    dealId: row.dealId,
    closeProbabilityPct: row.closeProbabilityPct,
    estimatedDaysToClose: row.estimatedDaysToClose,
    bayesianPriorUsed: row.bayesianPriorUsed,
    status: normalizedStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaDealVelocityPredictorRepository implements DealVelocityPredictorRepository {
  private async getClient() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<DealVelocityPredictionRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.dealVelocityPrediction.findFirst({
      where: { id, teamId },
    });
    return row ? mapRow(row as PrismaPredictionRow) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealVelocityPredictionRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.dealVelocityPrediction.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapRow(row as PrismaPredictionRow) : null;
  }

  async list(
    filter: ListPredictionsFilter,
  ): Promise<DealVelocityPredictionRecord[]> {
    const prisma = await this.getClient();
    const where: {
      teamId: string;
      dealId?: string;
      status?: string;
    } = { teamId: filter.teamId };

    if (filter.dealId) {
      where.dealId = filter.dealId;
    }
    if (filter.status) {
      where.status = filter.status;
    }

    const rows = await prisma.dealVelocityPrediction.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filter.limit ?? 50,
    });
    return rows.map((row) => mapRow(row as PrismaPredictionRow));
  }

  async create(
    input: CreatePredictionRecordInput,
  ): Promise<DealVelocityPredictionRecord> {
    const prisma = await this.getClient();
    const row = await prisma.dealVelocityPrediction.create({
      data: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        dealId: input.dealId,
        closeProbabilityPct: input.closeProbabilityPct,
        estimatedDaysToClose: input.estimatedDaysToClose,
        bayesianPriorUsed: input.bayesianPriorUsed,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson as never,
        createdByUserId: input.createdByUserId,
      },
    });
    return mapRow(row as PrismaPredictionRow);
  }

  async updateWithOptimisticLock(
    input: UpdatePredictionRecordInput,
  ): Promise<DealVelocityPredictionRecord | null> {
    const prisma = await this.getClient();
    const updated = await prisma.dealVelocityPrediction.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        closeProbabilityPct: input.closeProbabilityPct,
        estimatedDaysToClose: input.estimatedDaysToClose,
        bayesianPriorUsed: input.bayesianPriorUsed,
        status: input.status,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson as never,
        version: { increment: 1 },
      },
    });

    if (updated.count === 0) {
      return null;
    }

    const row = await prisma.dealVelocityPrediction.findFirst({
      where: { id: input.id, teamId: input.teamId },
    });
    return row ? mapRow(row as PrismaPredictionRow) : null;
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getClient();
    const deleted = await prisma.dealVelocityPrediction.deleteMany({
      where: { id, teamId },
    });
    return deleted.count > 0;
  }
}
