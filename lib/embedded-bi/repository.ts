import type { ReportScheduleRecord, ReportScheduleStatus } from "./types";

export interface CreateReportScheduleRecordData {
  id?: string;
  teamId: string;
  idempotencyKey: string;
  dashboardSlug: string;
  cronExpression: string;
  jwtTtlSeconds: number;
  embedTokenHash: string;
  renderP95Ms: number;
  status: ReportScheduleStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateReportScheduleRecordData {
  dashboardSlug?: string;
  cronExpression?: string;
  jwtTtlSeconds?: number;
  embedTokenHash?: string;
  renderP95Ms?: number;
  status?: ReportScheduleStatus;
  auditChecksum: string;
  payloadJson?: Record<string, unknown>;
}

export interface EmbeddedBiRepository {
  listByTeam(params: {
    teamId: string;
    status?: ReportScheduleStatus;
    dashboardSlug?: string;
    limit?: number;
  }): Promise<ReportScheduleRecord[]>;
  findById(teamId: string, id: string): Promise<ReportScheduleRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ReportScheduleRecord | null>;
  create(data: CreateReportScheduleRecordData): Promise<ReportScheduleRecord>;
  updateWithOptimisticLock(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    data: UpdateReportScheduleRecordData;
  }): Promise<ReportScheduleRecord | null>;
  deleteById(params: {
    teamId: string;
    id: string;
    expectedVersion?: number;
  }): Promise<boolean>;
}

interface RawPrismaReportSchedule {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dashboardSlug: string;
  cronExpression: string;
  jwtTtlSeconds: number;
  embedTokenHash: string;
  renderP95Ms: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PrismaReportScheduleDelegate {
  findMany(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, "asc" | "desc">;
    take?: number;
  }): Promise<RawPrismaReportSchedule[]>;
  findFirst(args: {
    where: Record<string, unknown>;
  }): Promise<RawPrismaReportSchedule | null>;
  findUnique(args: {
    where: Record<string, unknown>;
  }): Promise<RawPrismaReportSchedule | null>;
  create(args: {
    data: Record<string, unknown>;
  }): Promise<RawPrismaReportSchedule>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface PrismaClientLike {
  reportSchedule: PrismaReportScheduleDelegate;
}

function normalizeStatus(raw: string): ReportScheduleStatus {
  const upper = raw.toUpperCase();
  if (
    upper === "ACTIVE" ||
    upper === "PAUSED" ||
    upper === "REVOKED" ||
    upper === "DEGRADED"
  ) {
    return upper;
  }
  return "DEGRADED";
}

function normalizePayloadJson(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function mapPrismaRecord(raw: RawPrismaReportSchedule): ReportScheduleRecord {
  return {
    id: raw.id,
    teamId: raw.teamId,
    idempotencyKey: raw.idempotencyKey,
    dashboardSlug: raw.dashboardSlug,
    cronExpression: raw.cronExpression,
    jwtTtlSeconds: raw.jwtTtlSeconds,
    embedTokenHash: raw.embedTokenHash,
    renderP95Ms: raw.renderP95Ms,
    status: normalizeStatus(raw.status),
    version: raw.version,
    auditChecksum: raw.auditChecksum,
    payloadJson: normalizePayloadJson(raw.payloadJson),
    createdByUserId: raw.createdByUserId,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

export class PrismaEmbeddedBiRepository implements EmbeddedBiRepository {
  constructor(private readonly prismaClient?: PrismaClientLike) {}

  private async getDelegate(): Promise<PrismaReportScheduleDelegate> {
    if (this.prismaClient) {
      return this.prismaClient.reportSchedule;
    }
    const { default: prisma } = await import("@/lib/prisma");
    return (prisma as unknown as PrismaClientLike).reportSchedule;
  }

  async listByTeam(params: {
    teamId: string;
    status?: ReportScheduleStatus;
    dashboardSlug?: string;
    limit?: number;
  }): Promise<ReportScheduleRecord[]> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.status) {
      where.status = params.status;
    }
    if (params.dashboardSlug) {
      where.dashboardSlug = params.dashboardSlug;
    }
    const rows = await delegate.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit ?? 50,
    });
    return rows.map(mapPrismaRecord);
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<ReportScheduleRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? mapPrismaRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ReportScheduleRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapPrismaRecord(row) : null;
  }

  async create(
    data: CreateReportScheduleRecordData,
  ): Promise<ReportScheduleRecord> {
    const delegate = await this.getDelegate();
    const created = await delegate.create({
      data: {
        ...(data.id ? { id: data.id } : {}),
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        dashboardSlug: data.dashboardSlug,
        cronExpression: data.cronExpression,
        jwtTtlSeconds: data.jwtTtlSeconds,
        embedTokenHash: data.embedTokenHash,
        renderP95Ms: data.renderP95Ms,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapPrismaRecord(created);
  }

  async updateWithOptimisticLock(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    data: UpdateReportScheduleRecordData;
  }): Promise<ReportScheduleRecord | null> {
    const delegate = await this.getDelegate();
    const updateData: Record<string, unknown> = {
      auditChecksum: params.data.auditChecksum,
      version: params.expectedVersion + 1,
    };
    if (params.data.dashboardSlug !== undefined) {
      updateData.dashboardSlug = params.data.dashboardSlug;
    }
    if (params.data.cronExpression !== undefined) {
      updateData.cronExpression = params.data.cronExpression;
    }
    if (params.data.jwtTtlSeconds !== undefined) {
      updateData.jwtTtlSeconds = params.data.jwtTtlSeconds;
    }
    if (params.data.embedTokenHash !== undefined) {
      updateData.embedTokenHash = params.data.embedTokenHash;
    }
    if (params.data.renderP95Ms !== undefined) {
      updateData.renderP95Ms = params.data.renderP95Ms;
    }
    if (params.data.status !== undefined) {
      updateData.status = params.data.status;
    }
    if (params.data.payloadJson !== undefined) {
      updateData.payloadJson = params.data.payloadJson;
    }

    const result = await delegate.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: updateData,
    });

    if (result.count === 0) {
      return null;
    }

    return this.findById(params.teamId, params.id);
  }

  async deleteById(params: {
    teamId: string;
    id: string;
    expectedVersion?: number;
  }): Promise<boolean> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = {
      id: params.id,
      teamId: params.teamId,
    };
    if (params.expectedVersion !== undefined) {
      where.version = params.expectedVersion;
    }
    const result = await delegate.deleteMany({ where });
    return result.count > 0;
  }
}

export class InMemoryEmbeddedBiRepository implements EmbeddedBiRepository {
  private readonly records = new Map<string, ReportScheduleRecord>();
  private sequence = 0;

  async listByTeam(params: {
    teamId: string;
    status?: ReportScheduleStatus;
    dashboardSlug?: string;
    limit?: number;
  }): Promise<ReportScheduleRecord[]> {
    const items = Array.from(this.records.values())
      .filter((r) => r.teamId === params.teamId)
      .filter((r) => (params.status ? r.status === params.status : true))
      .filter((r) =>
        params.dashboardSlug ? r.dashboardSlug === params.dashboardSlug : true,
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return items.slice(0, params.limit ?? 50).map((r) => ({ ...r }));
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<ReportScheduleRecord | null> {
    const rec = this.records.get(id);
    if (!rec || rec.teamId !== teamId) {
      return null;
    }
    return { ...rec };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ReportScheduleRecord | null> {
    for (const rec of this.records.values()) {
      if (rec.teamId === teamId && rec.idempotencyKey === idempotencyKey) {
        return { ...rec };
      }
    }
    return null;
  }

  async create(
    data: CreateReportScheduleRecordData,
  ): Promise<ReportScheduleRecord> {
    const existing = await this.findByIdempotencyKey(
      data.teamId,
      data.idempotencyKey,
    );
    if (existing) {
      const duplicateErr = new Error(
        "Unique constraint failed on uq_f23_team_idempotency",
      ) as Error & { code?: string };
      duplicateErr.code = "P2002";
      throw duplicateErr;
    }

    this.sequence += 1;
    const now = new Date();
    const record: ReportScheduleRecord = {
      id: data.id ?? `rpt_mem_${this.sequence}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      dashboardSlug: data.dashboardSlug,
      cronExpression: data.cronExpression,
      jwtTtlSeconds: data.jwtTtlSeconds,
      embedTokenHash: data.embedTokenHash,
      renderP95Ms: data.renderP95Ms,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record };
  }

  async updateWithOptimisticLock(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    data: UpdateReportScheduleRecordData;
  }): Promise<ReportScheduleRecord | null> {
    const existing = this.records.get(params.id);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }

    const updated: ReportScheduleRecord = {
      ...existing,
      dashboardSlug: params.data.dashboardSlug ?? existing.dashboardSlug,
      cronExpression: params.data.cronExpression ?? existing.cronExpression,
      jwtTtlSeconds: params.data.jwtTtlSeconds ?? existing.jwtTtlSeconds,
      embedTokenHash: params.data.embedTokenHash ?? existing.embedTokenHash,
      renderP95Ms: params.data.renderP95Ms ?? existing.renderP95Ms,
      status: params.data.status ?? existing.status,
      auditChecksum: params.data.auditChecksum,
      payloadJson:
        params.data.payloadJson !== undefined
          ? { ...params.data.payloadJson }
          : existing.payloadJson,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.records.set(updated.id, updated);
    return { ...updated };
  }

  async deleteById(params: {
    teamId: string;
    id: string;
    expectedVersion?: number;
  }): Promise<boolean> {
    const existing = this.records.get(params.id);
    if (!existing || existing.teamId !== params.teamId) {
      return false;
    }
    if (
      params.expectedVersion !== undefined &&
      existing.version !== params.expectedVersion
    ) {
      return false;
    }
    return this.records.delete(params.id);
  }
}
