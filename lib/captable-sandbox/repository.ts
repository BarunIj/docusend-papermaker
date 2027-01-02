import { generateRecordId } from "./crypto";
import type {
  CapTableSandboxModelRecord,
  CapTableSandboxUsageEventRecord,
} from "./types";

export interface CreateModelRepoInput {
  teamId: string;
  dataroomId: string;
  name: string;
  status: string;
  preMoneyValuationUsd: number;
  newInvestmentUsd: number;
  optionPoolPct: number;
  revenueGrowthPct: number;
  grossMarginPct: number;
  boundsJson: Record<string, unknown>;
  scenarioOutputJson: Record<string, unknown>;
  goldenCellParityHash: string;
  allowRawSheetExport: boolean;
  idempotencyKey: string | null;
}

export interface UpdateModelRepoInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  data: {
    name?: string;
    status?: string;
    preMoneyValuationUsd?: number;
    newInvestmentUsd?: number;
    optionPoolPct?: number;
    revenueGrowthPct?: number;
    grossMarginPct?: number;
    boundsJson?: Record<string, unknown>;
    scenarioOutputJson?: Record<string, unknown>;
    goldenCellParityHash?: string;
    allowRawSheetExport?: boolean;
  };
}

export interface CreateUsageEventRepoInput {
  teamId: string;
  modelId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
}

export interface CapTableSandboxRepository {
  findModelById(
    teamId: string,
    id: string,
  ): Promise<CapTableSandboxModelRecord | null>;
  findModelByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CapTableSandboxModelRecord | null>;
  listModels(
    teamId: string,
    options?: { dataroomId?: string; status?: string },
  ): Promise<CapTableSandboxModelRecord[]>;
  createModel(input: CreateModelRepoInput): Promise<CapTableSandboxModelRecord>;
  updateModelWithVersion(
    input: UpdateModelRepoInput,
  ): Promise<CapTableSandboxModelRecord | null>;
  deleteModelCascade(teamId: string, id: string): Promise<boolean>;
  findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CapTableSandboxUsageEventRecord | null>;
  createUsageEvent(
    input: CreateUsageEventRepoInput,
  ): Promise<CapTableSandboxUsageEventRecord>;
  listUsageEvents(
    teamId: string,
    modelId?: string,
  ): Promise<CapTableSandboxUsageEventRecord[]>;
}

type PrismaLikeClient = {
  capTableSandboxModel: {
    findFirst: (args: Record<string, unknown>) => Promise<unknown>;
    findUnique: (args: Record<string, unknown>) => Promise<unknown>;
    findMany: (args: Record<string, unknown>) => Promise<unknown[]>;
    create: (args: Record<string, unknown>) => Promise<unknown>;
    updateMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
    deleteMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
  capTableSandboxUsageEvent: {
    findUnique: (args: Record<string, unknown>) => Promise<unknown>;
    findMany: (args: Record<string, unknown>) => Promise<unknown[]>;
    create: (args: Record<string, unknown>) => Promise<unknown>;
    deleteMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
};

async function getDefaultPrismaClient(): Promise<PrismaLikeClient> {
  const mod = await import("@/lib/prisma");
  return mod.default as unknown as PrismaLikeClient;
}

export class PrismaCapTableSandboxRepository implements CapTableSandboxRepository {
  private readonly prismaLoader: () => Promise<PrismaLikeClient>;

  constructor(
    prismaClientOrLoader?: PrismaLikeClient | (() => Promise<PrismaLikeClient>),
  ) {
    if (!prismaClientOrLoader) {
      this.prismaLoader = getDefaultPrismaClient;
    } else if (typeof prismaClientOrLoader === "function") {
      this.prismaLoader = prismaClientOrLoader;
    } else {
      const client = prismaClientOrLoader;
      this.prismaLoader = async () => client;
    }
  }

  async findModelById(
    teamId: string,
    id: string,
  ): Promise<CapTableSandboxModelRecord | null> {
    const prisma = await this.prismaLoader();
    const row = await prisma.capTableSandboxModel.findFirst({
      where: { id, teamId, deletedAt: null },
    });
    return (row as CapTableSandboxModelRecord | null) ?? null;
  }

  async findModelByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CapTableSandboxModelRecord | null> {
    const prisma = await this.prismaLoader();
    const row = await prisma.capTableSandboxModel.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
    if (!row) return null;
    const typed = row as CapTableSandboxModelRecord;
    return typed.deletedAt === null ? typed : null;
  }

  async listModels(
    teamId: string,
    options?: { dataroomId?: string; status?: string },
  ): Promise<CapTableSandboxModelRecord[]> {
    const prisma = await this.prismaLoader();
    const where: Record<string, unknown> = { teamId, deletedAt: null };
    if (options?.dataroomId) where.dataroomId = options.dataroomId;
    if (options?.status) where.status = options.status;
    const rows = await prisma.capTableSandboxModel.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });
    return rows as CapTableSandboxModelRecord[];
  }

  async createModel(
    input: CreateModelRepoInput,
  ): Promise<CapTableSandboxModelRecord> {
    const prisma = await this.prismaLoader();
    const row = await prisma.capTableSandboxModel.create({
      data: {
        teamId: input.teamId,
        dataroomId: input.dataroomId,
        name: input.name,
        status: input.status,
        preMoneyValuationUsd: input.preMoneyValuationUsd,
        newInvestmentUsd: input.newInvestmentUsd,
        optionPoolPct: input.optionPoolPct,
        revenueGrowthPct: input.revenueGrowthPct,
        grossMarginPct: input.grossMarginPct,
        boundsJson: input.boundsJson,
        scenarioOutputJson: input.scenarioOutputJson,
        goldenCellParityHash: input.goldenCellParityHash,
        allowRawSheetExport: false,
        idempotencyKey: input.idempotencyKey,
        version: 1,
      },
    });
    return row as CapTableSandboxModelRecord;
  }

  async updateModelWithVersion(
    input: UpdateModelRepoInput,
  ): Promise<CapTableSandboxModelRecord | null> {
    const prisma = await this.prismaLoader();
    const result = await prisma.capTableSandboxModel.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
        deletedAt: null,
      },
      data: {
        ...input.data,
        allowRawSheetExport: false,
        version: { increment: 1 },
      },
    });
    if (result.count === 0) return null;
    const updated = await prisma.capTableSandboxModel.findFirst({
      where: { id: input.id, teamId: input.teamId, deletedAt: null },
    });
    return (updated as CapTableSandboxModelRecord | null) ?? null;
  }

  async deleteModelCascade(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.prismaLoader();
    const existing = await prisma.capTableSandboxModel.findFirst({
      where: { id, teamId, deletedAt: null },
    });
    if (!existing) return false;
    await prisma.capTableSandboxUsageEvent.deleteMany({
      where: { teamId, modelId: id },
    });
    const deleted = await prisma.capTableSandboxModel.deleteMany({
      where: { id, teamId },
    });
    return deleted.count > 0;
  }

  async findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CapTableSandboxUsageEventRecord | null> {
    const prisma = await this.prismaLoader();
    const row = await prisma.capTableSandboxUsageEvent.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
    return (row as CapTableSandboxUsageEventRecord | null) ?? null;
  }

  async createUsageEvent(
    input: CreateUsageEventRepoInput,
  ): Promise<CapTableSandboxUsageEventRecord> {
    const prisma = await this.prismaLoader();
    const row = await prisma.capTableSandboxUsageEvent.create({
      data: {
        teamId: input.teamId,
        modelId: input.modelId,
        actorId: input.actorId,
        eventType: input.eventType,
        units: input.units,
        idempotencyKey: input.idempotencyKey,
        eventHash: input.eventHash,
        metadataJson: input.metadataJson,
      },
    });
    return row as CapTableSandboxUsageEventRecord;
  }

  async listUsageEvents(
    teamId: string,
    modelId?: string,
  ): Promise<CapTableSandboxUsageEventRecord[]> {
    const prisma = await this.prismaLoader();
    const where: Record<string, unknown> = { teamId };
    if (modelId) where.modelId = modelId;
    const rows = await prisma.capTableSandboxUsageEvent.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });
    return rows as CapTableSandboxUsageEventRecord[];
  }
}

/**
 * In-memory repository strictly for deterministic unit tests.
 */
export class InMemoryCapTableSandboxRepository implements CapTableSandboxRepository {
  private readonly models = new Map<string, CapTableSandboxModelRecord>();
  private readonly usageEvents = new Map<
    string,
    CapTableSandboxUsageEventRecord
  >();

  async findModelById(
    teamId: string,
    id: string,
  ): Promise<CapTableSandboxModelRecord | null> {
    const record = this.models.get(id);
    if (!record || record.teamId !== teamId || record.deletedAt !== null) {
      return null;
    }
    return structuredClone(record);
  }

  async findModelByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CapTableSandboxModelRecord | null> {
    for (const record of this.models.values()) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey &&
        record.deletedAt === null
      ) {
        return structuredClone(record);
      }
    }
    return null;
  }

  async listModels(
    teamId: string,
    options?: { dataroomId?: string; status?: string },
  ): Promise<CapTableSandboxModelRecord[]> {
    const results: CapTableSandboxModelRecord[] = [];
    for (const record of this.models.values()) {
      if (record.teamId !== teamId || record.deletedAt !== null) continue;
      if (options?.dataroomId && record.dataroomId !== options.dataroomId) {
        continue;
      }
      if (options?.status && record.status !== options.status) continue;
      results.push(structuredClone(record));
    }
    return results.sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    );
  }

  async createModel(
    input: CreateModelRepoInput,
  ): Promise<CapTableSandboxModelRecord> {
    const now = new Date();
    const record: CapTableSandboxModelRecord = {
      id: generateRecordId(),
      teamId: input.teamId,
      dataroomId: input.dataroomId,
      name: input.name,
      status: input.status,
      preMoneyValuationUsd: input.preMoneyValuationUsd,
      newInvestmentUsd: input.newInvestmentUsd,
      optionPoolPct: input.optionPoolPct,
      revenueGrowthPct: input.revenueGrowthPct,
      grossMarginPct: input.grossMarginPct,
      boundsJson: structuredClone(input.boundsJson),
      scenarioOutputJson: structuredClone(input.scenarioOutputJson),
      goldenCellParityHash: input.goldenCellParityHash,
      allowRawSheetExport: false,
      idempotencyKey: input.idempotencyKey,
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.models.set(record.id, record);
    return structuredClone(record);
  }

  async updateModelWithVersion(
    input: UpdateModelRepoInput,
  ): Promise<CapTableSandboxModelRecord | null> {
    const existing = this.models.get(input.id);
    if (
      !existing ||
      existing.teamId !== input.teamId ||
      existing.deletedAt !== null ||
      existing.version !== input.expectedVersion
    ) {
      return null;
    }
    const updated: CapTableSandboxModelRecord = {
      ...existing,
      ...input.data,
      allowRawSheetExport: false,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.models.set(updated.id, updated);
    return structuredClone(updated);
  }

  async deleteModelCascade(teamId: string, id: string): Promise<boolean> {
    const existing = this.models.get(id);
    if (
      !existing ||
      existing.teamId !== teamId ||
      existing.deletedAt !== null
    ) {
      return false;
    }
    this.models.delete(id);
    for (const [eventId, evt] of this.usageEvents.entries()) {
      if (evt.teamId === teamId && evt.modelId === id) {
        this.usageEvents.delete(eventId);
      }
    }
    return true;
  }

  async findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CapTableSandboxUsageEventRecord | null> {
    for (const evt of this.usageEvents.values()) {
      if (evt.teamId === teamId && evt.idempotencyKey === idempotencyKey) {
        return structuredClone(evt);
      }
    }
    return null;
  }

  async createUsageEvent(
    input: CreateUsageEventRepoInput,
  ): Promise<CapTableSandboxUsageEventRecord> {
    const record: CapTableSandboxUsageEventRecord = {
      id: generateRecordId(),
      teamId: input.teamId,
      modelId: input.modelId,
      actorId: input.actorId,
      eventType: input.eventType,
      units: input.units,
      idempotencyKey: input.idempotencyKey,
      eventHash: input.eventHash,
      metadataJson: structuredClone(input.metadataJson),
      createdAt: new Date(),
    };
    this.usageEvents.set(record.id, record);
    return structuredClone(record);
  }

  async listUsageEvents(
    teamId: string,
    modelId?: string,
  ): Promise<CapTableSandboxUsageEventRecord[]> {
    const results: CapTableSandboxUsageEventRecord[] = [];
    for (const evt of this.usageEvents.values()) {
      if (evt.teamId !== teamId) continue;
      if (modelId && evt.modelId !== modelId) continue;
      results.push(structuredClone(evt));
    }
    return results.sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    );
  }
}
