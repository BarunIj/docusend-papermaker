import { randomUUID } from "node:crypto";
import type {
  NlAiExecutionPlanRecord,
  NlAiExecutionUsageEventRecord,
  NlPlanStatus,
  PlanStep,
} from "./types";

export interface NlAiExecutionRepository {
  findById(teamId: string, id: string): Promise<NlAiExecutionPlanRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<NlAiExecutionPlanRecord | null>;
  list(params: {
    teamId: string;
    status?: NlPlanStatus;
    limit: number;
  }): Promise<NlAiExecutionPlanRecord[]>;
  create(
    record: Omit<NlAiExecutionPlanRecord, "createdAt" | "updatedAt">,
  ): Promise<NlAiExecutionPlanRecord>;
  updateWithOptimisticLock(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    patch: Partial<
      Pick<
        NlAiExecutionPlanRecord,
        | "status"
        | "approvedByUserId"
        | "approvedAt"
        | "frozenAt"
        | "planSignatureHex"
      >
    >;
  }): Promise<NlAiExecutionPlanRecord | null>;
  deleteCascade(teamId: string, id: string): Promise<boolean>;
  appendUsageEvent(
    event: Omit<NlAiExecutionUsageEventRecord, "id" | "createdAt">,
  ): Promise<NlAiExecutionUsageEventRecord>;
  listUsageEvents(teamId: string): Promise<NlAiExecutionUsageEventRecord[]>;
}

interface PrismaNlExecClientLike {
  nlAiExecutionPlan: {
    findFirst(
      args: Record<string, unknown>,
    ): Promise<Record<string, unknown> | null>;
    findMany(
      args: Record<string, unknown>,
    ): Promise<Array<Record<string, unknown>>>;
    create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
    updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
    deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
  nlAiExecutionUsageEvent: {
    create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
    findMany(
      args: Record<string, unknown>,
    ): Promise<Array<Record<string, unknown>>>;
    deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
}

function toIso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function mapPlanRow(row: Record<string, unknown>): NlAiExecutionPlanRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    dataroomId: row.dataroomId ? String(row.dataroomId) : null,
    promptText: String(row.promptText),
    status: String(row.status) as NlPlanStatus,
    requiresHitlApproval: Boolean(row.requiresHitlApproval),
    approvedByUserId: row.approvedByUserId
      ? String(row.approvedByUserId)
      : null,
    approvedAt: row.approvedAt ? toIso(row.approvedAt) : null,
    frozenAt: row.frozenAt ? toIso(row.frozenAt) : null,
    guardrailsJson: (row.guardrailsJson as Record<string, unknown>) ?? {},
    stepsDagJson: Array.isArray(row.stepsDagJson)
      ? (row.stepsDagJson as PlanStep[])
      : [],
    planSignatureHex: String(row.planSignatureHex),
    idempotencyKey: row.idempotencyKey ? String(row.idempotencyKey) : null,
    version: Number(row.version),
    deletedAt: row.deletedAt ? toIso(row.deletedAt) : null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapUsageRow(
  row: Record<string, unknown>,
): NlAiExecutionUsageEventRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    planId: row.planId ? String(row.planId) : null,
    actorId: String(row.actorId),
    eventType: String(row.eventType),
    units: Number(row.units),
    idempotencyKey: String(row.idempotencyKey),
    eventHash: String(row.eventHash),
    metadataJson: (row.metadataJson as Record<string, unknown>) ?? {},
    createdAt: toIso(row.createdAt),
  };
}

export class PrismaNlAiExecutionRepository implements NlAiExecutionRepository {
  private readonly injectedPrisma?: PrismaNlExecClientLike;

  constructor(prismaClient?: PrismaNlExecClientLike) {
    this.injectedPrisma = prismaClient;
  }

  private async getClient(): Promise<PrismaNlExecClientLike> {
    if (this.injectedPrisma) return this.injectedPrisma;
    const mod = await import("@/lib/prisma");
    return mod.default as unknown as PrismaNlExecClientLike;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<NlAiExecutionPlanRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.nlAiExecutionPlan.findFirst({
      where: { teamId, id, deletedAt: null },
    });
    return row ? mapPlanRow(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<NlAiExecutionPlanRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.nlAiExecutionPlan.findFirst({
      where: { teamId, idempotencyKey, deletedAt: null },
    });
    return row ? mapPlanRow(row) : null;
  }

  async list(params: {
    teamId: string;
    status?: NlPlanStatus;
    limit: number;
  }): Promise<NlAiExecutionPlanRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.nlAiExecutionPlan.findMany({
      where: {
        teamId: params.teamId,
        deletedAt: null,
        ...(params.status ? { status: params.status } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
    return rows.map(mapPlanRow);
  }

  async create(
    record: Omit<NlAiExecutionPlanRecord, "createdAt" | "updatedAt">,
  ): Promise<NlAiExecutionPlanRecord> {
    const prisma = await this.getClient();
    const row = await prisma.nlAiExecutionPlan.create({
      data: {
        id: record.id,
        teamId: record.teamId,
        dataroomId: record.dataroomId,
        promptText: record.promptText,
        status: record.status,
        requiresHitlApproval: record.requiresHitlApproval,
        approvedByUserId: record.approvedByUserId,
        approvedAt: record.approvedAt ? new Date(record.approvedAt) : null,
        frozenAt: record.frozenAt ? new Date(record.frozenAt) : null,
        guardrailsJson: record.guardrailsJson,
        stepsDagJson: record.stepsDagJson,
        planSignatureHex: record.planSignatureHex,
        idempotencyKey: record.idempotencyKey,
        version: record.version,
        deletedAt: null,
      },
    });
    return mapPlanRow(row);
  }

  async updateWithOptimisticLock(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    patch: Partial<
      Pick<
        NlAiExecutionPlanRecord,
        | "status"
        | "approvedByUserId"
        | "approvedAt"
        | "frozenAt"
        | "planSignatureHex"
      >
    >;
  }): Promise<NlAiExecutionPlanRecord | null> {
    const prisma = await this.getClient();
    const data: Record<string, unknown> = {
      version: params.expectedVersion + 1,
    };
    if (params.patch.status !== undefined) data.status = params.patch.status;
    if (params.patch.approvedByUserId !== undefined) {
      data.approvedByUserId = params.patch.approvedByUserId;
    }
    if (params.patch.approvedAt !== undefined) {
      data.approvedAt = params.patch.approvedAt
        ? new Date(params.patch.approvedAt)
        : null;
    }
    if (params.patch.frozenAt !== undefined) {
      data.frozenAt = params.patch.frozenAt
        ? new Date(params.patch.frozenAt)
        : null;
    }
    if (params.patch.planSignatureHex !== undefined) {
      data.planSignatureHex = params.patch.planSignatureHex;
    }
    const res = await prisma.nlAiExecutionPlan.updateMany({
      where: {
        teamId: params.teamId,
        id: params.id,
        version: params.expectedVersion,
        deletedAt: null,
      },
      data,
    });
    if (res.count === 0) return null;
    return this.findById(params.teamId, params.id);
  }

  async deleteCascade(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getClient();
    await prisma.nlAiExecutionUsageEvent.deleteMany({
      where: { teamId, planId: id },
    });
    const res = await prisma.nlAiExecutionPlan.deleteMany({
      where: { teamId, id },
    });
    return res.count > 0;
  }

  async appendUsageEvent(
    event: Omit<NlAiExecutionUsageEventRecord, "id" | "createdAt">,
  ): Promise<NlAiExecutionUsageEventRecord> {
    const prisma = await this.getClient();
    const row = await prisma.nlAiExecutionUsageEvent.create({
      data: {
        id: randomUUID(),
        teamId: event.teamId,
        planId: event.planId,
        actorId: event.actorId,
        eventType: event.eventType,
        units: event.units,
        idempotencyKey: event.idempotencyKey,
        eventHash: event.eventHash,
        metadataJson: event.metadataJson,
      },
    });
    return mapUsageRow(row);
  }

  async listUsageEvents(
    teamId: string,
  ): Promise<NlAiExecutionUsageEventRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.nlAiExecutionUsageEvent.findMany({
      where: { teamId },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapUsageRow);
  }
}

export class InMemoryNlAiExecutionRepository implements NlAiExecutionRepository {
  private readonly plans = new Map<string, NlAiExecutionPlanRecord>();
  private readonly usageEvents: NlAiExecutionUsageEventRecord[] = [];
  private readonly deletedIds = new Set<string>();

  async findById(
    teamId: string,
    id: string,
  ): Promise<NlAiExecutionPlanRecord | null> {
    const rec = this.plans.get(`${teamId}:${id}`);
    if (!rec || rec.deletedAt || this.deletedIds.has(`${teamId}:${id}`))
      return null;
    return { ...rec };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<NlAiExecutionPlanRecord | null> {
    for (const rec of this.plans.values()) {
      if (
        rec.teamId === teamId &&
        rec.idempotencyKey === idempotencyKey &&
        !rec.deletedAt
      ) {
        return { ...rec };
      }
    }
    return null;
  }

  async list(params: {
    teamId: string;
    status?: NlPlanStatus;
    limit: number;
  }): Promise<NlAiExecutionPlanRecord[]> {
    return Array.from(this.plans.values())
      .filter((r) => {
        if (r.teamId !== params.teamId || r.deletedAt) return false;
        if (params.status && r.status !== params.status) return false;
        return true;
      })
      .slice(0, params.limit)
      .map((r) => ({ ...r }));
  }

  async create(
    record: Omit<NlAiExecutionPlanRecord, "createdAt" | "updatedAt">,
  ): Promise<NlAiExecutionPlanRecord> {
    const now = new Date().toISOString();
    const created: NlAiExecutionPlanRecord = {
      ...record,
      createdAt: now,
      updatedAt: now,
    };
    this.plans.set(`${record.teamId}:${record.id}`, created);
    return { ...created };
  }

  async updateWithOptimisticLock(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    patch: Partial<
      Pick<
        NlAiExecutionPlanRecord,
        | "status"
        | "approvedByUserId"
        | "approvedAt"
        | "frozenAt"
        | "planSignatureHex"
      >
    >;
  }): Promise<NlAiExecutionPlanRecord | null> {
    const key = `${params.teamId}:${params.id}`;
    const existing = this.plans.get(key);
    if (
      !existing ||
      existing.deletedAt ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: NlAiExecutionPlanRecord = {
      ...existing,
      ...params.patch,
      version: existing.version + 1,
      updatedAt: new Date().toISOString(),
    };
    this.plans.set(key, updated);
    return { ...updated };
  }

  async deleteCascade(teamId: string, id: string): Promise<boolean> {
    const key = `${teamId}:${id}`;
    const existed = this.plans.delete(key);
    this.deletedIds.add(key);
    for (let i = this.usageEvents.length - 1; i >= 0; i--) {
      if (
        this.usageEvents[i].teamId === teamId &&
        this.usageEvents[i].planId === id
      ) {
        this.usageEvents.splice(i, 1);
      }
    }
    return existed;
  }

  async appendUsageEvent(
    event: Omit<NlAiExecutionUsageEventRecord, "id" | "createdAt">,
  ): Promise<NlAiExecutionUsageEventRecord> {
    const rec: NlAiExecutionUsageEventRecord = {
      ...event,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.usageEvents.push(rec);
    return { ...rec };
  }

  async listUsageEvents(
    teamId: string,
  ): Promise<NlAiExecutionUsageEventRecord[]> {
    return this.usageEvents
      .filter((e) => e.teamId === teamId)
      .map((e) => ({ ...e }));
  }
}
