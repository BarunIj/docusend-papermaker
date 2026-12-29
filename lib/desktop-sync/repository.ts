import type {
  DesktopDeltaOperation,
  DesktopSyncRecord,
  DesktopSyncStatus,
  ListDesktopSyncOptions,
} from "./types";

export interface RepositoryCreateData {
  teamId: string;
  idempotencyKey: string;
  deviceId: string;
  lastSeq: number;
  pendingOpsJson: DesktopDeltaOperation[];
  airGappedMode: boolean;
  status: DesktopSyncStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface RepositoryUpdateData {
  lastSeq: number;
  pendingOpsJson: DesktopDeltaOperation[];
  airGappedMode: boolean;
  status: DesktopSyncStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface DesktopSyncRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DesktopSyncRecord | null>;
  findById(teamId: string, id: string): Promise<DesktopSyncRecord | null>;
  listByTeam(options: ListDesktopSyncOptions): Promise<DesktopSyncRecord[]>;
  create(data: RepositoryCreateData): Promise<DesktopSyncRecord>;
  updateWithVersion(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: RepositoryUpdateData,
  ): Promise<DesktopSyncRecord | null>;
  deleteById(teamId: string, id: string): Promise<DesktopSyncRecord | null>;
}

interface PrismaRowLike {
  id: string;
  teamId: string;
  idempotencyKey: string;
  deviceId: string;
  lastSeq: number;
  pendingOpsJson: unknown;
  airGappedMode: boolean;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

function mapPrismaRow(row: PrismaRowLike): DesktopSyncRecord {
  const pendingOpsJson = Array.isArray(row.pendingOpsJson)
    ? (row.pendingOpsJson as DesktopDeltaOperation[])
    : [];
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
    deviceId: row.deviceId,
    lastSeq: row.lastSeq,
    pendingOpsJson,
    airGappedMode: row.airGappedMode,
    status: row.status as DesktopSyncStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaDesktopSyncRepository implements DesktopSyncRepository {
  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DesktopSyncRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.desktopSyncState.findUnique({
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
  ): Promise<DesktopSyncRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.desktopSyncState.findFirst({
      where: {
        id,
        teamId,
      },
    });
    return row ? mapPrismaRow(row) : null;
  }

  async listByTeam(
    options: ListDesktopSyncOptions,
  ): Promise<DesktopSyncRecord[]> {
    const { default: prisma } = await import("@/lib/prisma");
    const rows = await prisma.desktopSyncState.findMany({
      where: {
        teamId: options.teamId,
        ...(options.deviceId ? { deviceId: options.deviceId } : {}),
        ...(options.status ? { status: options.status } : {}),
      },
      orderBy: {
        updatedAt: "desc",
      },
      take: options.limit ?? 50,
    });
    return rows.map(mapPrismaRow);
  }

  async create(data: RepositoryCreateData): Promise<DesktopSyncRecord> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.desktopSyncState.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        deviceId: data.deviceId,
        lastSeq: data.lastSeq,
        pendingOpsJson: data.pendingOpsJson as unknown as object,
        airGappedMode: data.airGappedMode,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as unknown as object,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapPrismaRow(row);
  }

  async updateWithVersion(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: RepositoryUpdateData,
  ): Promise<DesktopSyncRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const result = await prisma.desktopSyncState.updateMany({
      where: {
        id,
        teamId,
        version: expectedVersion,
      },
      data: {
        lastSeq: data.lastSeq,
        pendingOpsJson: data.pendingOpsJson as unknown as object,
        airGappedMode: data.airGappedMode,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as unknown as object,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(teamId, id);
  }

  async deleteById(
    teamId: string,
    id: string,
  ): Promise<DesktopSyncRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const existing = await prisma.desktopSyncState.findFirst({
      where: { id, teamId },
    });
    if (!existing) {
      return null;
    }
    await prisma.desktopSyncState.deleteMany({
      where: { id, teamId },
    });
    return mapPrismaRow(existing);
  }
}
