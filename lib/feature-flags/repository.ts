import { randomUUID } from "node:crypto";

import type {
  ExperimentAssignmentRecord,
  ExperimentAssignmentStatus,
  ListAssignmentsFilter,
} from "./types";

export interface CreateAssignmentPersistenceData {
  teamId: string;
  idempotencyKey: string;
  flagKey: string;
  subjectKey: string;
  variant: string;
  rolloutPct: number;
  bucketScore: number;
  status: ExperimentAssignmentStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateAssignmentPersistenceData {
  teamId: string;
  id: string;
  expectedVersion: number;
  variant: string;
  rolloutPct: number;
  status: ExperimentAssignmentStatus;
  nextVersion: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface FeatureFlagsRepository {
  findById(
    teamId: string,
    id: string,
  ): Promise<ExperimentAssignmentRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ExperimentAssignmentRecord | null>;
  listByTeam(
    filter: ListAssignmentsFilter,
  ): Promise<ExperimentAssignmentRecord[]>;
  create(
    data: CreateAssignmentPersistenceData,
  ): Promise<ExperimentAssignmentRecord>;
  updateWithOptimisticLock(
    data: UpdateAssignmentPersistenceData,
  ): Promise<ExperimentAssignmentRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

interface RawExperimentAssignmentRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  flagKey: string;
  subjectKey: string;
  variant: string;
  rolloutPct: number;
  bucketScore: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PrismaExperimentAssignmentDelegate {
  findFirst: (args: {
    where: Record<string, unknown>;
  }) => Promise<RawExperimentAssignmentRow | null>;
  findUnique: (args: {
    where: {
      teamId_idempotencyKey: {
        teamId: string;
        idempotencyKey: string;
      };
    };
  }) => Promise<RawExperimentAssignmentRow | null>;
  findMany: (args: {
    where: Record<string, unknown>;
    orderBy: { createdAt: "desc" | "asc" };
    take?: number;
  }) => Promise<RawExperimentAssignmentRow[]>;
  create: (args: {
    data: Record<string, unknown>;
  }) => Promise<RawExperimentAssignmentRow>;
  updateMany: (args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }) => Promise<{ count: number }>;
  deleteMany: (args: {
    where: Record<string, unknown>;
  }) => Promise<{ count: number }>;
}

export interface PrismaClientLike {
  experimentAssignment: PrismaExperimentAssignmentDelegate;
}

function normalizeStatus(status: string): ExperimentAssignmentStatus {
  if (
    status === "ACTIVE" ||
    status === "PAUSED" ||
    status === "ROLLED_OUT" ||
    status === "DEGRADED"
  ) {
    return status;
  }
  return "DEGRADED";
}

function normalizePayload(payload: unknown): Record<string, unknown> {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    return payload as Record<string, unknown>;
  }
  return {};
}

function toRecord(row: RawExperimentAssignmentRow): ExperimentAssignmentRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    flagKey: row.flagKey,
    subjectKey: row.subjectKey,
    variant: row.variant,
    rolloutPct: row.rolloutPct,
    bucketScore: row.bucketScore,
    status: normalizeStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: normalizePayload(row.payloadJson),
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaFeatureFlagsRepository implements FeatureFlagsRepository {
  private readonly getPrismaClient: () => Promise<PrismaClientLike>;

  constructor(prismaClient?: PrismaClientLike) {
    if (prismaClient) {
      this.getPrismaClient = async () => prismaClient;
    } else {
      this.getPrismaClient = async () => {
        const { default: prisma } = await import("@/lib/prisma");
        return prisma as unknown as PrismaClientLike;
      };
    }
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<ExperimentAssignmentRecord | null> {
    const prisma = await this.getPrismaClient();
    const row = await prisma.experimentAssignment.findFirst({
      where: { id, teamId },
    });
    return row ? toRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ExperimentAssignmentRecord | null> {
    const prisma = await this.getPrismaClient();
    const row = await prisma.experimentAssignment.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? toRecord(row) : null;
  }

  async listByTeam(
    filter: ListAssignmentsFilter,
  ): Promise<ExperimentAssignmentRecord[]> {
    const prisma = await this.getPrismaClient();
    const where: Record<string, unknown> = {
      teamId: filter.teamId,
    };
    if (filter.flagKey) {
      where.flagKey = filter.flagKey;
    }
    if (filter.subjectKey) {
      where.subjectKey = filter.subjectKey;
    }
    if (filter.status) {
      where.status = filter.status;
    }

    const rows = await prisma.experimentAssignment.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filter.limit ?? 50,
    });
    return rows.map(toRecord);
  }

  async create(
    data: CreateAssignmentPersistenceData,
  ): Promise<ExperimentAssignmentRecord> {
    const prisma = await this.getPrismaClient();
    const row = await prisma.experimentAssignment.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        flagKey: data.flagKey,
        subjectKey: data.subjectKey,
        variant: data.variant,
        rolloutPct: data.rolloutPct,
        bucketScore: data.bucketScore,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return toRecord(row);
  }

  async updateWithOptimisticLock(
    data: UpdateAssignmentPersistenceData,
  ): Promise<ExperimentAssignmentRecord | null> {
    const prisma = await this.getPrismaClient();
    const result = await prisma.experimentAssignment.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: {
        variant: data.variant,
        rolloutPct: data.rolloutPct,
        status: data.status,
        version: data.nextVersion,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
      },
    });

    if (result.count === 0) {
      return null;
    }

    return this.findById(data.teamId, data.id);
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getPrismaClient();
    const result = await prisma.experimentAssignment.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}

export class InMemoryFeatureFlagsRepository implements FeatureFlagsRepository {
  private readonly records = new Map<string, ExperimentAssignmentRecord>();

  async findById(
    teamId: string,
    id: string,
  ): Promise<ExperimentAssignmentRecord | null> {
    const record = this.records.get(id);
    if (!record || record.teamId !== teamId) {
      return null;
    }
    return { ...record, payloadJson: { ...record.payloadJson } };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ExperimentAssignmentRecord | null> {
    for (const record of this.records.values()) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey
      ) {
        return { ...record, payloadJson: { ...record.payloadJson } };
      }
    }
    return null;
  }

  async listByTeam(
    filter: ListAssignmentsFilter,
  ): Promise<ExperimentAssignmentRecord[]> {
    const matches: ExperimentAssignmentRecord[] = [];
    for (const record of this.records.values()) {
      if (record.teamId !== filter.teamId) continue;
      if (filter.flagKey && record.flagKey !== filter.flagKey) continue;
      if (filter.subjectKey && record.subjectKey !== filter.subjectKey)
        continue;
      if (filter.status && record.status !== filter.status) continue;
      matches.push({ ...record, payloadJson: { ...record.payloadJson } });
    }
    matches.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return matches.slice(0, filter.limit ?? 50);
  }

  async create(
    data: CreateAssignmentPersistenceData,
  ): Promise<ExperimentAssignmentRecord> {
    const existing = await this.findByIdempotencyKey(
      data.teamId,
      data.idempotencyKey,
    );
    if (existing) {
      const error = new Error(
        "Unique constraint failed on uq_f25_team_idempotency",
      ) as Error & { code?: string };
      error.code = "P2002";
      throw error;
    }

    const now = new Date();
    const record: ExperimentAssignmentRecord = {
      id: `ff_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      flagKey: data.flagKey,
      subjectKey: data.subjectKey,
      variant: data.variant,
      rolloutPct: data.rolloutPct,
      bucketScore: data.bucketScore,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record, payloadJson: { ...record.payloadJson } };
  }

  async updateWithOptimisticLock(
    data: UpdateAssignmentPersistenceData,
  ): Promise<ExperimentAssignmentRecord | null> {
    const existing = this.records.get(data.id);
    if (
      !existing ||
      existing.teamId !== data.teamId ||
      existing.version !== data.expectedVersion
    ) {
      return null;
    }
    const updated: ExperimentAssignmentRecord = {
      ...existing,
      variant: data.variant,
      rolloutPct: data.rolloutPct,
      status: data.status,
      version: data.nextVersion,
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      updatedAt: new Date(),
    };
    this.records.set(updated.id, updated);
    return { ...updated, payloadJson: { ...updated.payloadJson } };
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const existing = this.records.get(id);
    if (!existing || existing.teamId !== teamId) {
      return false;
    }
    return this.records.delete(id);
  }
}
