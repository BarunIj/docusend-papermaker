import type { WebWorkspaceSessionRecord, WebWorkspaceStatus } from "./types";

export interface RepositoryCreateData {
  teamId: string;
  idempotencyKey: string;
  userId: string;
  prefsJson: Record<string, unknown>;
  onboardingDone: boolean;
  lcpMs: number;
  status: WebWorkspaceStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface RepositoryUpdateData {
  teamId: string;
  id: string;
  expectedVersion: number;
  prefsJson: Record<string, unknown>;
  onboardingDone: boolean;
  lcpMs: number;
  status: WebWorkspaceStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface WebWorkspaceRepository {
  findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<WebWorkspaceSessionRecord | null>;
  findById(
    teamId: string,
    id: string,
  ): Promise<WebWorkspaceSessionRecord | null>;
  listByTeam(
    teamId: string,
    filters?: { userId?: string; status?: WebWorkspaceStatus },
  ): Promise<WebWorkspaceSessionRecord[]>;
  create(data: RepositoryCreateData): Promise<WebWorkspaceSessionRecord>;
  updateWithVersion(
    data: RepositoryUpdateData,
  ): Promise<WebWorkspaceSessionRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

interface PrismaWebWorkspaceRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  userId: string;
  prefsJson: unknown;
  onboardingDone: boolean;
  lcpMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

function asJsonRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function normalizeStatus(raw: string): WebWorkspaceStatus {
  const upper = raw.toUpperCase();
  if (
    upper === "ACTIVE" ||
    upper === "STANDALONE" ||
    upper === "DEGRADED" ||
    upper === "ARCHIVED"
  ) {
    return upper;
  }
  return "ACTIVE";
}

function mapRow(row: PrismaWebWorkspaceRow): WebWorkspaceSessionRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    userId: row.userId,
    prefsJson: asJsonRecord(row.prefsJson),
    onboardingDone: row.onboardingDone,
    lcpMs: row.lcpMs,
    status: normalizeStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: asJsonRecord(row.payloadJson),
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaWebWorkspaceRepository implements WebWorkspaceRepository {
  private async getDelegate() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma.webWorkspaceSession;
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<WebWorkspaceSessionRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapRow(row as PrismaWebWorkspaceRow) : null;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<WebWorkspaceSessionRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? mapRow(row as PrismaWebWorkspaceRow) : null;
  }

  async listByTeam(
    teamId: string,
    filters?: { userId?: string; status?: WebWorkspaceStatus },
  ): Promise<WebWorkspaceSessionRecord[]> {
    const delegate = await this.getDelegate();
    const rows = await delegate.findMany({
      where: {
        teamId,
        ...(filters?.userId ? { userId: filters.userId } : {}),
        ...(filters?.status ? { status: filters.status } : {}),
      },
      orderBy: { updatedAt: "desc" },
    });
    return (rows as PrismaWebWorkspaceRow[]).map(mapRow);
  }

  async create(data: RepositoryCreateData): Promise<WebWorkspaceSessionRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        userId: data.userId,
        prefsJson: data.prefsJson,
        onboardingDone: data.onboardingDone,
        lcpMs: data.lcpMs,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRow(row as PrismaWebWorkspaceRow);
  }

  async updateWithVersion(
    data: RepositoryUpdateData,
  ): Promise<WebWorkspaceSessionRecord | null> {
    const delegate = await this.getDelegate();
    const updated = await delegate.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: {
        prefsJson: data.prefsJson,
        onboardingDone: data.onboardingDone,
        lcpMs: data.lcpMs,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
      },
    });
    if (updated.count === 0) {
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
