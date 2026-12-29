import type {
  BuyerIntentPayload,
  BuyerIntentSignalRecord,
  BuyerIntentStatus,
} from "./types";

export interface CreateSignalRecordData {
  teamId: string;
  idempotencyKey: string;
  viewerSessionId: string;
  intentScore: number;
  normalizedDwellMs: number;
  botFiltered: boolean;
  status: BuyerIntentStatus;
  version: number;
  auditChecksum: string;
  payloadJson: BuyerIntentPayload;
  createdByUserId: string;
}

export interface UpdateSignalRecordData {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: BuyerIntentStatus;
  auditChecksum: string;
  payloadJson: BuyerIntentPayload;
}

export interface BuyerIntentDetectorRepository {
  findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<BuyerIntentSignalRecord | null>;

  findByIdForTeam(
    teamId: string,
    id: string,
  ): Promise<BuyerIntentSignalRecord | null>;

  listByTeam(params: {
    teamId: string;
    viewerSessionId?: string;
    status?: BuyerIntentStatus;
    limit: number;
  }): Promise<BuyerIntentSignalRecord[]>;

  create(data: CreateSignalRecordData): Promise<BuyerIntentSignalRecord>;

  updateWithOptimisticLock(
    data: UpdateSignalRecordData,
  ): Promise<BuyerIntentSignalRecord | null>;

  deleteForTeam(teamId: string, id: string): Promise<boolean>;
}

function mapRow(row: {
  id: string;
  teamId: string;
  idempotencyKey: string;
  viewerSessionId: string;
  intentScore: number;
  normalizedDwellMs: number;
  botFiltered: boolean;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}): BuyerIntentSignalRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    viewerSessionId: row.viewerSessionId,
    intentScore: row.intentScore,
    normalizedDwellMs: row.normalizedDwellMs,
    botFiltered: row.botFiltered,
    status: row.status as BuyerIntentStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: row.payloadJson as BuyerIntentPayload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaBuyerIntentDetectorRepository implements BuyerIntentDetectorRepository {
  private async getClient() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma;
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<BuyerIntentSignalRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.buyerIntentSignal.findUnique({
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
  ): Promise<BuyerIntentSignalRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.buyerIntentSignal.findFirst({
      where: { id, teamId },
    });
    return row ? mapRow(row) : null;
  }

  async listByTeam(params: {
    teamId: string;
    viewerSessionId?: string;
    status?: BuyerIntentStatus;
    limit: number;
  }): Promise<BuyerIntentSignalRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.buyerIntentSignal.findMany({
      where: {
        teamId: params.teamId,
        ...(params.viewerSessionId
          ? { viewerSessionId: params.viewerSessionId }
          : {}),
        ...(params.status ? { status: params.status } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
    return rows.map((row) => mapRow(row));
  }

  async create(data: CreateSignalRecordData): Promise<BuyerIntentSignalRecord> {
    const prisma = await this.getClient();
    const row = await prisma.buyerIntentSignal.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        viewerSessionId: data.viewerSessionId,
        intentScore: data.intentScore,
        normalizedDwellMs: data.normalizedDwellMs,
        botFiltered: data.botFiltered,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as unknown as object,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRow(row);
  }

  async updateWithOptimisticLock(
    data: UpdateSignalRecordData,
  ): Promise<BuyerIntentSignalRecord | null> {
    const prisma = await this.getClient();
    const result = await prisma.buyerIntentSignal.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: {
        status: data.status,
        version: { increment: 1 },
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as unknown as object,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findByIdForTeam(data.teamId, data.id);
  }

  async deleteForTeam(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getClient();
    const result = await prisma.buyerIntentSignal.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
