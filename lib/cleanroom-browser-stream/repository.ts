import type { CleanroomBrowserStreamRecord } from "./types";

export interface CreateRecordParams {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  codec: string;
  frameLatencyMs: number;
  zeroClientCache: boolean;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateRecordParams {
  id: string;
  teamId: string;
  expectedVersion: number;
  status: string;
  codec: string;
  frameLatencyMs: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface CleanroomBrowserStreamRepository {
  findByTeam(
    teamId: string,
    dataroomId?: string,
  ): Promise<CleanroomBrowserStreamRecord[]>;
  findById(
    id: string,
    teamId: string,
  ): Promise<CleanroomBrowserStreamRecord | null>;
  findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CleanroomBrowserStreamRecord | null>;
  create(params: CreateRecordParams): Promise<CleanroomBrowserStreamRecord>;
  updateWithOptimisticLock(
    params: UpdateRecordParams,
  ): Promise<CleanroomBrowserStreamRecord | null>;
  deleteById(id: string, teamId: string): Promise<boolean>;
}

function normalizeRecord(row: {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  codec: string;
  frameLatencyMs: number;
  zeroClientCache: boolean;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}): CleanroomBrowserStreamRecord {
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
    dataroomId: row.dataroomId,
    codec: row.codec,
    frameLatencyMs: row.frameLatencyMs,
    zeroClientCache: row.zeroClientCache,
    status: row.status,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaCleanroomBrowserStreamRepository implements CleanroomBrowserStreamRepository {
  private async getClient() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma.cleanroomBrowserStream;
  }

  async findByTeam(
    teamId: string,
    dataroomId?: string,
  ): Promise<CleanroomBrowserStreamRecord[]> {
    const model = await this.getClient();
    const rows = await model.findMany({
      where: {
        teamId,
        ...(dataroomId ? { dataroomId } : {}),
      },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(normalizeRecord);
  }

  async findById(
    id: string,
    teamId: string,
  ): Promise<CleanroomBrowserStreamRecord | null> {
    const model = await this.getClient();
    const row = await model.findFirst({
      where: { id, teamId },
    });
    return row ? normalizeRecord(row) : null;
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CleanroomBrowserStreamRecord | null> {
    const model = await this.getClient();
    const row = await model.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? normalizeRecord(row) : null;
  }

  async create(
    params: CreateRecordParams,
  ): Promise<CleanroomBrowserStreamRecord> {
    const model = await this.getClient();
    const row = await model.create({
      data: {
        teamId: params.teamId,
        idempotencyKey: params.idempotencyKey,
        dataroomId: params.dataroomId,
        codec: params.codec,
        frameLatencyMs: params.frameLatencyMs,
        zeroClientCache: params.zeroClientCache,
        status: params.status,
        version: params.version,
        auditChecksum: params.auditChecksum,
        payloadJson: params.payloadJson as object,
        createdByUserId: params.createdByUserId,
      },
    });
    return normalizeRecord(row);
  }

  async updateWithOptimisticLock(
    params: UpdateRecordParams,
  ): Promise<CleanroomBrowserStreamRecord | null> {
    const model = await this.getClient();
    const result = await model.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: {
        status: params.status,
        codec: params.codec,
        frameLatencyMs: params.frameLatencyMs,
        auditChecksum: params.auditChecksum,
        payloadJson: params.payloadJson as object,
        version: { increment: 1 },
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(params.id, params.teamId);
  }

  async deleteById(id: string, teamId: string): Promise<boolean> {
    const model = await this.getClient();
    const result = await model.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
