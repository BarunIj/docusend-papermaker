import { generateOpaqueId } from "./crypto";
import type {
  LiveCobrowsingSessionRecord,
  LiveCobrowsingUsageEventRecord,
} from "./types";

export interface CreateSessionRow {
  teamId: string;
  dataroomId: string;
  documentId: string;
  hostUserId: string;
  title: string;
  status: string;
  currentPage: number;
  pointerX: number;
  pointerY: number;
  pointerSyncMs: number;
  reconnectSequence: number;
  actionItemsJson: unknown;
  telemetryJson: unknown;
  idempotencyKey: string | null;
}

export interface UpdateSessionRow {
  teamId: string;
  sessionId: string;
  expectedVersion: number;
  data: Partial<{
    title: string;
    status: string;
    currentPage: number;
    pointerX: number;
    pointerY: number;
    pointerSyncMs: number;
    reconnectSequence: number;
    actionItemsJson: unknown;
    telemetryJson: unknown;
  }>;
}

export interface CreateUsageEventRow {
  teamId: string;
  sessionId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: unknown;
}

export interface LiveCobrowsingRepository {
  findSessionById(
    teamId: string,
    sessionId: string,
    includeDeleted?: boolean,
  ): Promise<LiveCobrowsingSessionRecord | null>;
  findSessionByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<LiveCobrowsingSessionRecord | null>;
  listSessions(params: {
    teamId: string;
    dataroomId?: string;
    status?: string;
    limit: number;
  }): Promise<LiveCobrowsingSessionRecord[]>;
  createSession(row: CreateSessionRow): Promise<LiveCobrowsingSessionRecord>;
  updateSessionOptimistic(
    params: UpdateSessionRow,
  ): Promise<LiveCobrowsingSessionRecord | null>;
  deleteSessionCascade(
    teamId: string,
    sessionId: string,
  ): Promise<{ deletedSession: boolean; deletedUsageEvents: number }>;
  appendUsageEvent(
    row: CreateUsageEventRow,
  ): Promise<LiveCobrowsingUsageEventRecord>;
  listUsageEvents(
    teamId: string,
    sessionId?: string,
    limit?: number,
  ): Promise<LiveCobrowsingUsageEventRecord[]>;
}

interface PrismaLikeClient {
  liveCobrowsingSession: {
    findFirst: (
      args: Record<string, unknown>,
    ) => Promise<LiveCobrowsingSessionRecord | null>;
    findMany: (
      args: Record<string, unknown>,
    ) => Promise<LiveCobrowsingSessionRecord[]>;
    create: (
      args: Record<string, unknown>,
    ) => Promise<LiveCobrowsingSessionRecord>;
    updateMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
    deleteMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
  liveCobrowsingUsageEvent: {
    findFirst: (
      args: Record<string, unknown>,
    ) => Promise<LiveCobrowsingUsageEventRecord | null>;
    findMany: (
      args: Record<string, unknown>,
    ) => Promise<LiveCobrowsingUsageEventRecord[]>;
    create: (
      args: Record<string, unknown>,
    ) => Promise<LiveCobrowsingUsageEventRecord>;
    deleteMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
}

export class PrismaLiveCobrowsingRepository implements LiveCobrowsingRepository {
  private readonly injectedClient?: PrismaLikeClient;

  constructor(prismaClient?: PrismaLikeClient) {
    this.injectedClient = prismaClient;
  }

  private async getClient(): Promise<PrismaLikeClient> {
    if (this.injectedClient) {
      return this.injectedClient;
    }
    const { default: prisma } = await import("@/lib/prisma");
    return prisma as unknown as PrismaLikeClient;
  }

  async findSessionById(
    teamId: string,
    sessionId: string,
    includeDeleted = false,
  ): Promise<LiveCobrowsingSessionRecord | null> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = { id: sessionId, teamId };
    if (!includeDeleted) {
      where.deletedAt = null;
    }
    return prisma.liveCobrowsingSession.findFirst({ where });
  }

  async findSessionByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<LiveCobrowsingSessionRecord | null> {
    const prisma = await this.getClient();
    return prisma.liveCobrowsingSession.findFirst({
      where: { teamId, idempotencyKey },
    });
  }

  async listSessions(params: {
    teamId: string;
    dataroomId?: string;
    status?: string;
    limit: number;
  }): Promise<LiveCobrowsingSessionRecord[]> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = {
      teamId: params.teamId,
      deletedAt: null,
    };
    if (params.dataroomId) {
      where.dataroomId = params.dataroomId;
    }
    if (params.status) {
      where.status = params.status;
    }
    return prisma.liveCobrowsingSession.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      take: params.limit,
    });
  }

  async createSession(
    row: CreateSessionRow,
  ): Promise<LiveCobrowsingSessionRecord> {
    const prisma = await this.getClient();
    return prisma.liveCobrowsingSession.create({
      data: {
        teamId: row.teamId,
        dataroomId: row.dataroomId,
        documentId: row.documentId,
        hostUserId: row.hostUserId,
        title: row.title,
        status: row.status,
        currentPage: row.currentPage,
        pointerX: row.pointerX,
        pointerY: row.pointerY,
        pointerSyncMs: row.pointerSyncMs,
        reconnectSequence: row.reconnectSequence,
        actionItemsJson: row.actionItemsJson,
        telemetryJson: row.telemetryJson,
        idempotencyKey: row.idempotencyKey,
        version: 1,
      },
    });
  }

  async updateSessionOptimistic(
    params: UpdateSessionRow,
  ): Promise<LiveCobrowsingSessionRecord | null> {
    const prisma = await this.getClient();
    const result = await prisma.liveCobrowsingSession.updateMany({
      where: {
        id: params.sessionId,
        teamId: params.teamId,
        version: params.expectedVersion,
        deletedAt: null,
      },
      data: {
        ...params.data,
        version: params.expectedVersion + 1,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return prisma.liveCobrowsingSession.findFirst({
      where: {
        id: params.sessionId,
        teamId: params.teamId,
        deletedAt: null,
      },
    });
  }

  async deleteSessionCascade(
    teamId: string,
    sessionId: string,
  ): Promise<{ deletedSession: boolean; deletedUsageEvents: number }> {
    const prisma = await this.getClient();
    const usageResult = await prisma.liveCobrowsingUsageEvent.deleteMany({
      where: { teamId, sessionId },
    });
    const sessionResult = await prisma.liveCobrowsingSession.deleteMany({
      where: { id: sessionId, teamId },
    });
    return {
      deletedSession: sessionResult.count > 0,
      deletedUsageEvents: usageResult.count,
    };
  }

  async appendUsageEvent(
    row: CreateUsageEventRow,
  ): Promise<LiveCobrowsingUsageEventRecord> {
    const prisma = await this.getClient();
    const existing = await prisma.liveCobrowsingUsageEvent.findFirst({
      where: { teamId: row.teamId, idempotencyKey: row.idempotencyKey },
    });
    if (existing) {
      return existing;
    }
    return prisma.liveCobrowsingUsageEvent.create({
      data: {
        teamId: row.teamId,
        sessionId: row.sessionId,
        actorId: row.actorId,
        eventType: row.eventType,
        units: row.units,
        idempotencyKey: row.idempotencyKey,
        eventHash: row.eventHash,
        metadataJson: row.metadataJson,
      },
    });
  }

  async listUsageEvents(
    teamId: string,
    sessionId?: string,
    limit = 50,
  ): Promise<LiveCobrowsingUsageEventRecord[]> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = { teamId };
    if (sessionId) {
      where.sessionId = sessionId;
    }
    return prisma.liveCobrowsingUsageEvent.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

/**
 * In-memory repository strictly for isolated unit tests.
 * Never instantiate in production API routes.
 */
export class InMemoryLiveCobrowsingRepository implements LiveCobrowsingRepository {
  private readonly sessions = new Map<string, LiveCobrowsingSessionRecord>();
  private readonly usageEvents = new Map<
    string,
    LiveCobrowsingUsageEventRecord
  >();

  async findSessionById(
    teamId: string,
    sessionId: string,
    includeDeleted = false,
  ): Promise<LiveCobrowsingSessionRecord | null> {
    const record = this.sessions.get(sessionId);
    if (!record || record.teamId !== teamId) return null;
    if (!includeDeleted && record.deletedAt !== null) return null;
    return { ...record };
  }

  async findSessionByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<LiveCobrowsingSessionRecord | null> {
    for (const record of this.sessions.values()) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey
      ) {
        return { ...record };
      }
    }
    return null;
  }

  async listSessions(params: {
    teamId: string;
    dataroomId?: string;
    status?: string;
    limit: number;
  }): Promise<LiveCobrowsingSessionRecord[]> {
    const results: LiveCobrowsingSessionRecord[] = [];
    for (const record of this.sessions.values()) {
      if (record.teamId !== params.teamId) continue;
      if (record.deletedAt !== null) continue;
      if (params.dataroomId && record.dataroomId !== params.dataroomId)
        continue;
      if (params.status && record.status !== params.status) continue;
      results.push({ ...record });
    }
    results.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    return results.slice(0, params.limit);
  }

  async createSession(
    row: CreateSessionRow,
  ): Promise<LiveCobrowsingSessionRecord> {
    const now = new Date();
    const record: LiveCobrowsingSessionRecord = {
      id: generateOpaqueId("lcb"),
      teamId: row.teamId,
      dataroomId: row.dataroomId,
      documentId: row.documentId,
      hostUserId: row.hostUserId,
      title: row.title,
      status: row.status,
      currentPage: row.currentPage,
      pointerX: row.pointerX,
      pointerY: row.pointerY,
      pointerSyncMs: row.pointerSyncMs,
      reconnectSequence: row.reconnectSequence,
      actionItemsJson: row.actionItemsJson,
      telemetryJson: row.telemetryJson,
      idempotencyKey: row.idempotencyKey,
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(record.id, record);
    return { ...record };
  }

  async updateSessionOptimistic(
    params: UpdateSessionRow,
  ): Promise<LiveCobrowsingSessionRecord | null> {
    const existing = this.sessions.get(params.sessionId);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.deletedAt !== null ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: LiveCobrowsingSessionRecord = {
      ...existing,
      ...params.data,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.sessions.set(updated.id, updated);
    return { ...updated };
  }

  async deleteSessionCascade(
    teamId: string,
    sessionId: string,
  ): Promise<{ deletedSession: boolean; deletedUsageEvents: number }> {
    const existing = this.sessions.get(sessionId);
    let deletedUsageEvents = 0;
    for (const [id, evt] of this.usageEvents.entries()) {
      if (evt.teamId === teamId && evt.sessionId === sessionId) {
        this.usageEvents.delete(id);
        deletedUsageEvents += 1;
      }
    }
    if (!existing || existing.teamId !== teamId) {
      return { deletedSession: false, deletedUsageEvents };
    }
    this.sessions.delete(sessionId);
    return { deletedSession: true, deletedUsageEvents };
  }

  async appendUsageEvent(
    row: CreateUsageEventRow,
  ): Promise<LiveCobrowsingUsageEventRecord> {
    for (const evt of this.usageEvents.values()) {
      if (
        evt.teamId === row.teamId &&
        evt.idempotencyKey === row.idempotencyKey
      ) {
        return { ...evt };
      }
    }
    const record: LiveCobrowsingUsageEventRecord = {
      id: generateOpaqueId("lcb_evt"),
      teamId: row.teamId,
      sessionId: row.sessionId,
      actorId: row.actorId,
      eventType: row.eventType,
      units: row.units,
      idempotencyKey: row.idempotencyKey,
      eventHash: row.eventHash,
      metadataJson: row.metadataJson,
      createdAt: new Date(),
    };
    this.usageEvents.set(record.id, record);
    return { ...record };
  }

  async listUsageEvents(
    teamId: string,
    sessionId?: string,
    limit = 50,
  ): Promise<LiveCobrowsingUsageEventRecord[]> {
    const results: LiveCobrowsingUsageEventRecord[] = [];
    for (const evt of this.usageEvents.values()) {
      if (evt.teamId !== teamId) continue;
      if (sessionId && evt.sessionId !== sessionId) continue;
      results.push({ ...evt });
    }
    results.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return results.slice(0, limit);
  }
}
