import { randomUUID } from "node:crypto";
import type {
  AllowedMcpTool,
  McpSessionStatus,
  VdrMcpSessionRecord,
  VdrMcpUsageEventRecord,
} from "./types";

export interface VdrMcpRepository {
  findById(teamId: string, id: string): Promise<VdrMcpSessionRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrMcpSessionRecord | null>;
  list(params: {
    teamId: string;
    status?: McpSessionStatus;
    dataroomId?: string;
    limit: number;
  }): Promise<VdrMcpSessionRecord[]>;
  create(
    record: Omit<VdrMcpSessionRecord, "createdAt" | "updatedAt">,
  ): Promise<VdrMcpSessionRecord>;
  updateWithOptimisticLock(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    patch: Partial<
      Pick<
        VdrMcpSessionRecord,
        "status" | "allowedToolsJson" | "attestationSigHex" | "lastToolCallAt"
      >
    >;
  }): Promise<VdrMcpSessionRecord | null>;
  deleteCascade(teamId: string, id: string): Promise<boolean>;
  appendUsageEvent(
    event: Omit<VdrMcpUsageEventRecord, "id" | "createdAt">,
  ): Promise<VdrMcpUsageEventRecord>;
  listUsageEvents(teamId: string): Promise<VdrMcpUsageEventRecord[]>;
}

interface PrismaMcpClientLike {
  vdrMcpSession: {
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
  vdrMcpUsageEvent: {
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

function mapSessionRow(row: Record<string, unknown>): VdrMcpSessionRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    dataroomId: String(row.dataroomId),
    agentName: String(row.agentName),
    oauthScope: String(row.oauthScope),
    rebacSubject: String(row.rebacSubject),
    status: String(row.status) as McpSessionStatus,
    allowedToolsJson: Array.isArray(row.allowedToolsJson)
      ? (row.allowedToolsJson as AllowedMcpTool[])
      : [],
    sandboxPolicyJson: (row.sandboxPolicyJson as Record<string, unknown>) ?? {},
    attestationSigHex: String(row.attestationSigHex),
    lastToolCallAt: row.lastToolCallAt ? toIso(row.lastToolCallAt) : null,
    idempotencyKey: row.idempotencyKey ? String(row.idempotencyKey) : null,
    version: Number(row.version),
    deletedAt: row.deletedAt ? toIso(row.deletedAt) : null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapUsageRow(row: Record<string, unknown>): VdrMcpUsageEventRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    sessionId: row.sessionId ? String(row.sessionId) : null,
    actorId: String(row.actorId),
    eventType: String(row.eventType),
    units: Number(row.units),
    idempotencyKey: String(row.idempotencyKey),
    eventHash: String(row.eventHash),
    metadataJson: (row.metadataJson as Record<string, unknown>) ?? {},
    createdAt: toIso(row.createdAt),
  };
}

export class PrismaVdrMcpRepository implements VdrMcpRepository {
  private readonly injectedPrisma?: PrismaMcpClientLike;

  constructor(prismaClient?: PrismaMcpClientLike) {
    this.injectedPrisma = prismaClient;
  }

  private async getClient(): Promise<PrismaMcpClientLike> {
    if (this.injectedPrisma) return this.injectedPrisma;
    const mod = await import("@/lib/prisma");
    return mod.default as unknown as PrismaMcpClientLike;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<VdrMcpSessionRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.vdrMcpSession.findFirst({
      where: { teamId, id, deletedAt: null },
    });
    return row ? mapSessionRow(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrMcpSessionRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.vdrMcpSession.findFirst({
      where: { teamId, idempotencyKey, deletedAt: null },
    });
    return row ? mapSessionRow(row) : null;
  }

  async list(params: {
    teamId: string;
    status?: McpSessionStatus;
    dataroomId?: string;
    limit: number;
  }): Promise<VdrMcpSessionRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.vdrMcpSession.findMany({
      where: {
        teamId: params.teamId,
        deletedAt: null,
        ...(params.status ? { status: params.status } : {}),
        ...(params.dataroomId ? { dataroomId: params.dataroomId } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
    return rows.map(mapSessionRow);
  }

  async create(
    record: Omit<VdrMcpSessionRecord, "createdAt" | "updatedAt">,
  ): Promise<VdrMcpSessionRecord> {
    const prisma = await this.getClient();
    const row = await prisma.vdrMcpSession.create({
      data: {
        id: record.id,
        teamId: record.teamId,
        dataroomId: record.dataroomId,
        agentName: record.agentName,
        oauthScope: record.oauthScope,
        rebacSubject: record.rebacSubject,
        status: record.status,
        allowedToolsJson: record.allowedToolsJson,
        sandboxPolicyJson: record.sandboxPolicyJson,
        attestationSigHex: record.attestationSigHex,
        lastToolCallAt: record.lastToolCallAt
          ? new Date(record.lastToolCallAt)
          : null,
        idempotencyKey: record.idempotencyKey,
        version: record.version,
        deletedAt: null,
      },
    });
    return mapSessionRow(row);
  }

  async updateWithOptimisticLock(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    patch: Partial<
      Pick<
        VdrMcpSessionRecord,
        "status" | "allowedToolsJson" | "attestationSigHex" | "lastToolCallAt"
      >
    >;
  }): Promise<VdrMcpSessionRecord | null> {
    const prisma = await this.getClient();
    const data: Record<string, unknown> = {
      version: params.expectedVersion + 1,
    };
    if (params.patch.status !== undefined) data.status = params.patch.status;
    if (params.patch.allowedToolsJson !== undefined) {
      data.allowedToolsJson = params.patch.allowedToolsJson;
    }
    if (params.patch.attestationSigHex !== undefined) {
      data.attestationSigHex = params.patch.attestationSigHex;
    }
    if (params.patch.lastToolCallAt !== undefined) {
      data.lastToolCallAt = params.patch.lastToolCallAt
        ? new Date(params.patch.lastToolCallAt)
        : null;
    }
    const res = await prisma.vdrMcpSession.updateMany({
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
    await prisma.vdrMcpUsageEvent.deleteMany({
      where: { teamId, sessionId: id },
    });
    const res = await prisma.vdrMcpSession.deleteMany({
      where: { teamId, id },
    });
    return res.count > 0;
  }

  async appendUsageEvent(
    event: Omit<VdrMcpUsageEventRecord, "id" | "createdAt">,
  ): Promise<VdrMcpUsageEventRecord> {
    const prisma = await this.getClient();
    const row = await prisma.vdrMcpUsageEvent.create({
      data: {
        id: randomUUID(),
        teamId: event.teamId,
        sessionId: event.sessionId,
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

  async listUsageEvents(teamId: string): Promise<VdrMcpUsageEventRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.vdrMcpUsageEvent.findMany({
      where: { teamId },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapUsageRow);
  }
}

export class InMemoryVdrMcpRepository implements VdrMcpRepository {
  private readonly sessions = new Map<string, VdrMcpSessionRecord>();
  private readonly usageEvents: VdrMcpUsageEventRecord[] = [];
  private readonly deletedIds = new Set<string>();

  async findById(
    teamId: string,
    id: string,
  ): Promise<VdrMcpSessionRecord | null> {
    const rec = this.sessions.get(`${teamId}:${id}`);
    if (!rec || rec.deletedAt || this.deletedIds.has(`${teamId}:${id}`))
      return null;
    return { ...rec };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrMcpSessionRecord | null> {
    for (const rec of this.sessions.values()) {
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
    status?: McpSessionStatus;
    dataroomId?: string;
    limit: number;
  }): Promise<VdrMcpSessionRecord[]> {
    return Array.from(this.sessions.values())
      .filter((r) => {
        if (r.teamId !== params.teamId || r.deletedAt) return false;
        if (params.status && r.status !== params.status) return false;
        if (params.dataroomId && r.dataroomId !== params.dataroomId)
          return false;
        return true;
      })
      .slice(0, params.limit)
      .map((r) => ({ ...r }));
  }

  async create(
    record: Omit<VdrMcpSessionRecord, "createdAt" | "updatedAt">,
  ): Promise<VdrMcpSessionRecord> {
    const now = new Date().toISOString();
    const created: VdrMcpSessionRecord = {
      ...record,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(`${record.teamId}:${record.id}`, created);
    return { ...created };
  }

  async updateWithOptimisticLock(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    patch: Partial<
      Pick<
        VdrMcpSessionRecord,
        "status" | "allowedToolsJson" | "attestationSigHex" | "lastToolCallAt"
      >
    >;
  }): Promise<VdrMcpSessionRecord | null> {
    const key = `${params.teamId}:${params.id}`;
    const existing = this.sessions.get(key);
    if (
      !existing ||
      existing.deletedAt ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: VdrMcpSessionRecord = {
      ...existing,
      ...params.patch,
      version: existing.version + 1,
      updatedAt: new Date().toISOString(),
    };
    this.sessions.set(key, updated);
    return { ...updated };
  }

  async deleteCascade(teamId: string, id: string): Promise<boolean> {
    const key = `${teamId}:${id}`;
    const existed = this.sessions.delete(key);
    this.deletedIds.add(key);
    for (let i = this.usageEvents.length - 1; i >= 0; i--) {
      if (
        this.usageEvents[i].teamId === teamId &&
        this.usageEvents[i].sessionId === id
      ) {
        this.usageEvents.splice(i, 1);
      }
    }
    return existed;
  }

  async appendUsageEvent(
    event: Omit<VdrMcpUsageEventRecord, "id" | "createdAt">,
  ): Promise<VdrMcpUsageEventRecord> {
    const rec: VdrMcpUsageEventRecord = {
      ...event,
      id: randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.usageEvents.push(rec);
    return { ...rec };
  }

  async listUsageEvents(teamId: string): Promise<VdrMcpUsageEventRecord[]> {
    return this.usageEvents
      .filter((e) => e.teamId === teamId)
      .map((e) => ({ ...e }));
  }
}
