import type {
  ListMobileSyncCursorsFilter,
  MobileSyncCursorRecord,
  PwaSyncStatus,
} from "./types";

export interface CreateCursorPersistenceInput {
  teamId: string;
  idempotencyKey: string;
  deviceId: string;
  cursorToken: string;
  pendingMutations: number;
  pushSubscribed: boolean;
  lighthouseScore: number;
  status: PwaSyncStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateCursorPersistenceInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  cursorToken: string;
  pendingMutations: number;
  pushSubscribed: boolean;
  lighthouseScore: number;
  status: PwaSyncStatus;
  nextVersion: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface PwaSyncRepository {
  findById(id: string): Promise<MobileSyncCursorRecord | null>;
  findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<MobileSyncCursorRecord | null>;
  listByTeam(
    filter: ListMobileSyncCursorsFilter,
  ): Promise<MobileSyncCursorRecord[]>;
  create(input: CreateCursorPersistenceInput): Promise<MobileSyncCursorRecord>;
  updateWithOptimisticLock(
    input: UpdateCursorPersistenceInput,
  ): Promise<MobileSyncCursorRecord | null>;
  deleteByIdAndTeam(id: string, teamId: string): Promise<boolean>;
}

function normalizeRecord(row: {
  id: string;
  teamId: string;
  idempotencyKey: string;
  deviceId: string;
  cursorToken: string;
  pendingMutations: number;
  pushSubscribed: boolean;
  lighthouseScore: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}): MobileSyncCursorRecord {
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
    deviceId: row.deviceId,
    cursorToken: row.cursorToken,
    pendingMutations: row.pendingMutations,
    pushSubscribed: row.pushSubscribed,
    lighthouseScore: row.lighthouseScore,
    status: row.status as PwaSyncStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaPwaSyncRepository implements PwaSyncRepository {
  private async getClient() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma;
  }

  async findById(id: string): Promise<MobileSyncCursorRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.mobileSyncCursor.findUnique({ where: { id } });
    return row ? normalizeRecord(row) : null;
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<MobileSyncCursorRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.mobileSyncCursor.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? normalizeRecord(row) : null;
  }

  async listByTeam(
    filter: ListMobileSyncCursorsFilter,
  ): Promise<MobileSyncCursorRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.mobileSyncCursor.findMany({
      where: {
        teamId: filter.teamId,
        ...(filter.deviceId ? { deviceId: filter.deviceId } : {}),
        ...(filter.status ? { status: filter.status } : {}),
      },
      orderBy: { updatedAt: "desc" },
      take: filter.limit,
    });
    return rows.map(normalizeRecord);
  }

  async create(
    input: CreateCursorPersistenceInput,
  ): Promise<MobileSyncCursorRecord> {
    const prisma = await this.getClient();
    const row = await prisma.mobileSyncCursor.create({
      data: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        deviceId: input.deviceId,
        cursorToken: input.cursorToken,
        pendingMutations: input.pendingMutations,
        pushSubscribed: input.pushSubscribed,
        lighthouseScore: input.lighthouseScore,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson as object,
        createdByUserId: input.createdByUserId,
      },
    });
    return normalizeRecord(row);
  }

  async updateWithOptimisticLock(
    input: UpdateCursorPersistenceInput,
  ): Promise<MobileSyncCursorRecord | null> {
    const prisma = await this.getClient();
    const result = await prisma.mobileSyncCursor.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        cursorToken: input.cursorToken,
        pendingMutations: input.pendingMutations,
        pushSubscribed: input.pushSubscribed,
        lighthouseScore: input.lighthouseScore,
        status: input.status,
        version: input.nextVersion,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson as object,
      },
    });
    if (result.count === 0) {
      return null;
    }
    const updated = await prisma.mobileSyncCursor.findUnique({
      where: { id: input.id },
    });
    return updated ? normalizeRecord(updated) : null;
  }

  async deleteByIdAndTeam(id: string, teamId: string): Promise<boolean> {
    const prisma = await this.getClient();
    const result = await prisma.mobileSyncCursor.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
