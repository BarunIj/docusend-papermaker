import { randomUUID } from "node:crypto";
import type {
  DeadLetterEntry,
  DealSignalSubscriptionRecord,
  DealSignalUsageEventRecord,
  SignalFilterConfig,
} from "./types";

export interface CreateSubscriptionData {
  teamId: string;
  targetUrl: string;
  workflowBusTarget: string;
  status: string;
  minDwellSeconds: number;
  maxRetries: number;
  lastSignatureHex: string;
  signalFilterJson: SignalFilterConfig;
  idempotencyKey: string | null;
}

export interface UpdateSubscriptionData {
  teamId: string;
  id: string;
  expectedVersion: number;
  targetUrl?: string;
  workflowBusTarget?: string;
  status?: string;
  minDwellSeconds?: number;
  maxRetries?: number;
  retryCount?: number;
  deadLetterCount?: number;
  lastSignatureHex?: string;
  deadLetterQueueJson?: DeadLetterEntry[];
  signalFilterJson?: SignalFilterConfig;
  deletedAt?: Date | null;
}

export interface CreateUsageEventData {
  teamId: string;
  subscriptionId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
}

export interface DealSignalBusRepository {
  listSubscriptions(teamId: string): Promise<DealSignalSubscriptionRecord[]>;
  findSubscriptionById(
    teamId: string,
    id: string,
  ): Promise<DealSignalSubscriptionRecord | null>;
  findSubscriptionByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealSignalSubscriptionRecord | null>;
  createSubscription(
    data: CreateSubscriptionData,
  ): Promise<DealSignalSubscriptionRecord>;
  updateSubscriptionOptimistic(
    data: UpdateSubscriptionData,
  ): Promise<DealSignalSubscriptionRecord | null>;
  deleteSubscriptionCascade(teamId: string, id: string): Promise<boolean>;
  listUsageEvents(teamId: string): Promise<DealSignalUsageEventRecord[]>;
  findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealSignalUsageEventRecord | null>;
  createUsageEvent(
    data: CreateUsageEventData,
  ): Promise<DealSignalUsageEventRecord>;
}

function asDeadLetterArray(value: unknown): DeadLetterEntry[] {
  return Array.isArray(value) ? (value as DeadLetterEntry[]) : [];
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function mapPrismaSubscription(row: {
  id: string;
  teamId: string;
  targetUrl: string;
  workflowBusTarget: string;
  status: string;
  minDwellSeconds: number;
  maxRetries: number;
  retryCount: number;
  deadLetterCount: number;
  lastSignatureHex: string;
  deadLetterQueueJson: unknown;
  signalFilterJson: unknown;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): DealSignalSubscriptionRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    targetUrl: row.targetUrl,
    workflowBusTarget: row.workflowBusTarget,
    status: row.status,
    minDwellSeconds: row.minDwellSeconds,
    maxRetries: row.maxRetries,
    retryCount: row.retryCount,
    deadLetterCount: row.deadLetterCount,
    lastSignatureHex: row.lastSignatureHex,
    deadLetterQueueJson: asDeadLetterArray(row.deadLetterQueueJson),
    signalFilterJson: asObject(row.signalFilterJson) as SignalFilterConfig,
    idempotencyKey: row.idempotencyKey,
    version: row.version,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapPrismaUsageEvent(row: {
  id: string;
  teamId: string;
  subscriptionId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: unknown;
  createdAt: Date;
}): DealSignalUsageEventRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    subscriptionId: row.subscriptionId,
    actorId: row.actorId,
    eventType: row.eventType,
    units: row.units,
    idempotencyKey: row.idempotencyKey,
    eventHash: row.eventHash,
    metadataJson: asObject(row.metadataJson),
    createdAt: row.createdAt,
  };
}

export class PrismaDealSignalBusRepository implements DealSignalBusRepository {
  private async getPrisma() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma;
  }

  async listSubscriptions(
    teamId: string,
  ): Promise<DealSignalSubscriptionRecord[]> {
    const prisma = await this.getPrisma();
    const rows = await prisma.dealSignalSubscription.findMany({
      where: { teamId, deletedAt: null },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapPrismaSubscription);
  }

  async findSubscriptionById(
    teamId: string,
    id: string,
  ): Promise<DealSignalSubscriptionRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.dealSignalSubscription.findFirst({
      where: { id, teamId, deletedAt: null },
    });
    return row ? mapPrismaSubscription(row) : null;
  }

  async findSubscriptionByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealSignalSubscriptionRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.dealSignalSubscription.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
    if (!row || row.deletedAt !== null) {
      return null;
    }
    return mapPrismaSubscription(row);
  }

  async createSubscription(
    data: CreateSubscriptionData,
  ): Promise<DealSignalSubscriptionRecord> {
    const prisma = await this.getPrisma();
    const row = await prisma.dealSignalSubscription.create({
      data: {
        teamId: data.teamId,
        targetUrl: data.targetUrl,
        workflowBusTarget: data.workflowBusTarget,
        status: data.status,
        minDwellSeconds: data.minDwellSeconds,
        maxRetries: data.maxRetries,
        retryCount: 0,
        deadLetterCount: 0,
        lastSignatureHex: data.lastSignatureHex,
        deadLetterQueueJson: [],
        signalFilterJson: data.signalFilterJson as object,
        idempotencyKey: data.idempotencyKey,
        version: 1,
      },
    });
    return mapPrismaSubscription(row);
  }

  async updateSubscriptionOptimistic(
    data: UpdateSubscriptionData,
  ): Promise<DealSignalSubscriptionRecord | null> {
    const prisma = await this.getPrisma();
    const result = await prisma.dealSignalSubscription.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
        deletedAt: null,
      },
      data: {
        ...(data.targetUrl !== undefined ? { targetUrl: data.targetUrl } : {}),
        ...(data.workflowBusTarget !== undefined
          ? { workflowBusTarget: data.workflowBusTarget }
          : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.minDwellSeconds !== undefined
          ? { minDwellSeconds: data.minDwellSeconds }
          : {}),
        ...(data.maxRetries !== undefined
          ? { maxRetries: data.maxRetries }
          : {}),
        ...(data.retryCount !== undefined
          ? { retryCount: data.retryCount }
          : {}),
        ...(data.deadLetterCount !== undefined
          ? { deadLetterCount: data.deadLetterCount }
          : {}),
        ...(data.lastSignatureHex !== undefined
          ? { lastSignatureHex: data.lastSignatureHex }
          : {}),
        ...(data.deadLetterQueueJson !== undefined
          ? { deadLetterQueueJson: data.deadLetterQueueJson as object[] }
          : {}),
        ...(data.signalFilterJson !== undefined
          ? { signalFilterJson: data.signalFilterJson as object }
          : {}),
        ...(data.deletedAt !== undefined ? { deletedAt: data.deletedAt } : {}),
        version: { increment: 1 },
      },
    });
    if (result.count === 0) {
      return null;
    }
    const updated = await prisma.dealSignalSubscription.findFirst({
      where: { id: data.id, teamId: data.teamId },
    });
    return updated ? mapPrismaSubscription(updated) : null;
  }

  async deleteSubscriptionCascade(
    teamId: string,
    id: string,
  ): Promise<boolean> {
    const prisma = await this.getPrisma();
    const deleted = await prisma.$transaction(async (tx) => {
      await tx.dealSignalUsageEvent.deleteMany({
        where: { teamId, subscriptionId: id },
      });
      const res = await tx.dealSignalSubscription.deleteMany({
        where: { id, teamId },
      });
      return res.count > 0;
    });
    return deleted;
  }

  async listUsageEvents(teamId: string): Promise<DealSignalUsageEventRecord[]> {
    const prisma = await this.getPrisma();
    const rows = await prisma.dealSignalUsageEvent.findMany({
      where: { teamId },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapPrismaUsageEvent);
  }

  async findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealSignalUsageEventRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.dealSignalUsageEvent.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
    return row ? mapPrismaUsageEvent(row) : null;
  }

  async createUsageEvent(
    data: CreateUsageEventData,
  ): Promise<DealSignalUsageEventRecord> {
    const prisma = await this.getPrisma();
    const row = await prisma.dealSignalUsageEvent.create({
      data: {
        teamId: data.teamId,
        subscriptionId: data.subscriptionId,
        actorId: data.actorId,
        eventType: data.eventType,
        units: data.units,
        idempotencyKey: data.idempotencyKey,
        eventHash: data.eventHash,
        metadataJson: data.metadataJson as object,
      },
    });
    return mapPrismaUsageEvent(row);
  }
}

/**
 * In-memory repository strictly for automated tests.
 */
export class InMemoryDealSignalBusRepository implements DealSignalBusRepository {
  private readonly subscriptions = new Map<
    string,
    DealSignalSubscriptionRecord
  >();
  private readonly usageEvents = new Map<string, DealSignalUsageEventRecord>();

  async listSubscriptions(
    teamId: string,
  ): Promise<DealSignalSubscriptionRecord[]> {
    return Array.from(this.subscriptions.values())
      .filter((s) => s.teamId === teamId && s.deletedAt === null)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((s) => structuredClone(s));
  }

  async findSubscriptionById(
    teamId: string,
    id: string,
  ): Promise<DealSignalSubscriptionRecord | null> {
    const row = this.subscriptions.get(id);
    if (!row || row.teamId !== teamId || row.deletedAt !== null) {
      return null;
    }
    return structuredClone(row);
  }

  async findSubscriptionByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealSignalSubscriptionRecord | null> {
    for (const row of this.subscriptions.values()) {
      if (
        row.teamId === teamId &&
        row.idempotencyKey === idempotencyKey &&
        row.deletedAt === null
      ) {
        return structuredClone(row);
      }
    }
    return null;
  }

  async createSubscription(
    data: CreateSubscriptionData,
  ): Promise<DealSignalSubscriptionRecord> {
    if (data.idempotencyKey) {
      const existing = await this.findSubscriptionByIdempotencyKey(
        data.teamId,
        data.idempotencyKey,
      );
      if (existing) return existing;
    }
    const now = new Date();
    const record: DealSignalSubscriptionRecord = {
      id: `dss_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      teamId: data.teamId,
      targetUrl: data.targetUrl,
      workflowBusTarget: data.workflowBusTarget,
      status: data.status,
      minDwellSeconds: data.minDwellSeconds,
      maxRetries: data.maxRetries,
      retryCount: 0,
      deadLetterCount: 0,
      lastSignatureHex: data.lastSignatureHex,
      deadLetterQueueJson: [],
      signalFilterJson: structuredClone(data.signalFilterJson),
      idempotencyKey: data.idempotencyKey,
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.subscriptions.set(record.id, record);
    return structuredClone(record);
  }

  async updateSubscriptionOptimistic(
    data: UpdateSubscriptionData,
  ): Promise<DealSignalSubscriptionRecord | null> {
    const existing = this.subscriptions.get(data.id);
    if (
      !existing ||
      existing.teamId !== data.teamId ||
      existing.deletedAt !== null ||
      existing.version !== data.expectedVersion
    ) {
      return null;
    }
    const updated: DealSignalSubscriptionRecord = {
      ...existing,
      targetUrl: data.targetUrl ?? existing.targetUrl,
      workflowBusTarget: data.workflowBusTarget ?? existing.workflowBusTarget,
      status: data.status ?? existing.status,
      minDwellSeconds: data.minDwellSeconds ?? existing.minDwellSeconds,
      maxRetries: data.maxRetries ?? existing.maxRetries,
      retryCount: data.retryCount ?? existing.retryCount,
      deadLetterCount: data.deadLetterCount ?? existing.deadLetterCount,
      lastSignatureHex: data.lastSignatureHex ?? existing.lastSignatureHex,
      deadLetterQueueJson: data.deadLetterQueueJson
        ? structuredClone(data.deadLetterQueueJson)
        : existing.deadLetterQueueJson,
      signalFilterJson: data.signalFilterJson
        ? structuredClone(data.signalFilterJson)
        : existing.signalFilterJson,
      deletedAt:
        data.deletedAt !== undefined ? data.deletedAt : existing.deletedAt,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.subscriptions.set(updated.id, updated);
    return structuredClone(updated);
  }

  async deleteSubscriptionCascade(
    teamId: string,
    id: string,
  ): Promise<boolean> {
    const existing = this.subscriptions.get(id);
    if (!existing || existing.teamId !== teamId) {
      return false;
    }
    this.subscriptions.delete(id);
    for (const [evId, ev] of this.usageEvents.entries()) {
      if (ev.teamId === teamId && ev.subscriptionId === id) {
        this.usageEvents.delete(evId);
      }
    }
    return true;
  }

  async listUsageEvents(teamId: string): Promise<DealSignalUsageEventRecord[]> {
    return Array.from(this.usageEvents.values())
      .filter((e) => e.teamId === teamId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((e) => structuredClone(e));
  }

  async findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealSignalUsageEventRecord | null> {
    for (const row of this.usageEvents.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return structuredClone(row);
      }
    }
    return null;
  }

  async createUsageEvent(
    data: CreateUsageEventData,
  ): Promise<DealSignalUsageEventRecord> {
    const existing = await this.findUsageEventByIdempotencyKey(
      data.teamId,
      data.idempotencyKey,
    );
    if (existing) return existing;
    const record: DealSignalUsageEventRecord = {
      id: `dsu_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      teamId: data.teamId,
      subscriptionId: data.subscriptionId,
      actorId: data.actorId,
      eventType: data.eventType,
      units: data.units,
      idempotencyKey: data.idempotencyKey,
      eventHash: data.eventHash,
      metadataJson: structuredClone(data.metadataJson),
      createdAt: new Date(),
    };
    this.usageEvents.set(record.id, record);
    return structuredClone(record);
  }
}
