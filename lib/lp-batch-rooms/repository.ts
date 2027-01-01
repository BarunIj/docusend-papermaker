import { generateId } from "./crypto";
import type {
  AppendUsageEventRepoInput,
  CreateRunRepoInput,
  ListRunsRepoFilter,
  LpAllocation,
  LpBatchRoomRunRecord,
  LpBatchRoomsRepository,
  LpBatchRoomStatus,
  LpBatchRoomUsageEventRecord,
  LpBatchRoomUsageEventType,
  LpCoverNote,
  UpdateRunRepoPatch,
} from "./types";

interface PrismaRunRow {
  id: string;
  teamId: string;
  fundName: string;
  quarterLabel: string;
  status: string;
  manifestChecksumHex: string;
  lpCount: number;
  dryRunVerified: boolean;
  lpAllocationsJson: unknown;
  coverNotesJson: unknown;
  committedAt: Date | null;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface PrismaUsageEventRow {
  id: string;
  teamId: string;
  runId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: unknown;
  createdAt: Date;
}

export interface PrismaLpBatchRoomsClient {
  lpBatchRoomRun: {
    create: (args: { data: Record<string, unknown> }) => Promise<PrismaRunRow>;
    findFirst: (args: {
      where: Record<string, unknown>;
    }) => Promise<PrismaRunRow | null>;
    findMany: (args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, "asc" | "desc">;
      take?: number;
    }) => Promise<PrismaRunRow[]>;
    updateMany: (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => Promise<{ count: number }>;
    deleteMany: (args: {
      where: Record<string, unknown>;
    }) => Promise<{ count: number }>;
  };
  lpBatchRoomUsageEvent: {
    create: (args: {
      data: Record<string, unknown>;
    }) => Promise<PrismaUsageEventRow>;
    findFirst: (args: {
      where: Record<string, unknown>;
    }) => Promise<PrismaUsageEventRow | null>;
    findMany: (args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, "asc" | "desc">;
    }) => Promise<PrismaUsageEventRow[]>;
    deleteMany: (args: {
      where: Record<string, unknown>;
    }) => Promise<{ count: number }>;
  };
}

function mapRunRow(row: PrismaRunRow): LpBatchRoomRunRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    fundName: row.fundName,
    quarterLabel: row.quarterLabel,
    status: row.status as LpBatchRoomStatus,
    manifestChecksumHex: row.manifestChecksumHex,
    lpCount: row.lpCount,
    dryRunVerified: row.dryRunVerified,
    lpAllocationsJson: Array.isArray(row.lpAllocationsJson)
      ? (row.lpAllocationsJson as LpAllocation[])
      : [],
    coverNotesJson: Array.isArray(row.coverNotesJson)
      ? (row.coverNotesJson as LpCoverNote[])
      : [],
    committedAt: row.committedAt,
    idempotencyKey: row.idempotencyKey,
    version: row.version,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapUsageEventRow(
  row: PrismaUsageEventRow,
): LpBatchRoomUsageEventRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    runId: row.runId,
    actorId: row.actorId,
    eventType: row.eventType as LpBatchRoomUsageEventType,
    units: row.units,
    idempotencyKey: row.idempotencyKey,
    eventHash: row.eventHash,
    metadataJson:
      row.metadataJson &&
      typeof row.metadataJson === "object" &&
      !Array.isArray(row.metadataJson)
        ? (row.metadataJson as Record<string, unknown>)
        : {},
    createdAt: row.createdAt,
  };
}

async function loadPrismaClient(
  override?: PrismaLpBatchRoomsClient,
): Promise<PrismaLpBatchRoomsClient> {
  if (override) {
    return override;
  }
  const { default: prisma } = await import("@/lib/prisma");
  return prisma as unknown as PrismaLpBatchRoomsClient;
}

export class PrismaLpBatchRoomsRepository implements LpBatchRoomsRepository {
  private readonly prismaOverride?: PrismaLpBatchRoomsClient;

  constructor(prismaOverride?: PrismaLpBatchRoomsClient) {
    this.prismaOverride = prismaOverride;
  }

  private async db(): Promise<PrismaLpBatchRoomsClient> {
    return loadPrismaClient(this.prismaOverride);
  }

  async createRun(input: CreateRunRepoInput): Promise<LpBatchRoomRunRecord> {
    const prisma = await this.db();
    const row = await prisma.lpBatchRoomRun.create({
      data: {
        ...(input.id ? { id: input.id } : {}),
        teamId: input.teamId,
        fundName: input.fundName,
        quarterLabel: input.quarterLabel,
        status: input.status,
        manifestChecksumHex: input.manifestChecksumHex,
        lpCount: input.lpCount,
        dryRunVerified: input.dryRunVerified,
        lpAllocationsJson: input.lpAllocationsJson,
        coverNotesJson: input.coverNotesJson,
        committedAt: input.committedAt ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        version: 1,
        deletedAt: null,
      },
    });
    return mapRunRow(row);
  }

  async findRunById(
    teamId: string,
    runId: string,
  ): Promise<LpBatchRoomRunRecord | null> {
    const prisma = await this.db();
    const row = await prisma.lpBatchRoomRun.findFirst({
      where: {
        id: runId,
        teamId,
        deletedAt: null,
      },
    });
    return row ? mapRunRow(row) : null;
  }

  async findRunByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<LpBatchRoomRunRecord | null> {
    const prisma = await this.db();
    const row = await prisma.lpBatchRoomRun.findFirst({
      where: {
        teamId,
        idempotencyKey,
        deletedAt: null,
      },
    });
    return row ? mapRunRow(row) : null;
  }

  async listRuns(filter: ListRunsRepoFilter): Promise<LpBatchRoomRunRecord[]> {
    const prisma = await this.db();
    const where: Record<string, unknown> = {
      teamId: filter.teamId,
      deletedAt: null,
    };
    if (filter.status) {
      where.status = filter.status;
    }
    if (filter.quarterLabel) {
      where.quarterLabel = filter.quarterLabel;
    }
    const rows = await prisma.lpBatchRoomRun.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filter.limit ?? 50,
    });
    return rows.map(mapRunRow);
  }

  async updateRunWithVersion(
    teamId: string,
    runId: string,
    expectedVersion: number,
    patch: UpdateRunRepoPatch,
  ): Promise<LpBatchRoomRunRecord | null> {
    const prisma = await this.db();
    const data: Record<string, unknown> = {
      version: expectedVersion + 1,
    };
    if (patch.status !== undefined) data.status = patch.status;
    if (patch.dryRunVerified !== undefined) {
      data.dryRunVerified = patch.dryRunVerified;
    }
    if (patch.coverNotesJson !== undefined) {
      data.coverNotesJson = patch.coverNotesJson;
    }
    if (patch.committedAt !== undefined) {
      data.committedAt = patch.committedAt;
    }

    const updated = await prisma.lpBatchRoomRun.updateMany({
      where: {
        id: runId,
        teamId,
        version: expectedVersion,
        deletedAt: null,
      },
      data,
    });

    if (updated.count === 0) {
      return null;
    }

    const row = await prisma.lpBatchRoomRun.findFirst({
      where: {
        id: runId,
        teamId,
        deletedAt: null,
      },
    });
    return row ? mapRunRow(row) : null;
  }

  async deleteRunCascade(teamId: string, runId: string): Promise<boolean> {
    const prisma = await this.db();
    const existing = await prisma.lpBatchRoomRun.findFirst({
      where: { id: runId, teamId },
    });
    if (!existing) {
      return false;
    }
    await prisma.lpBatchRoomUsageEvent.deleteMany({
      where: { teamId, runId },
    });
    const deleted = await prisma.lpBatchRoomRun.deleteMany({
      where: { id: runId, teamId },
    });
    return deleted.count > 0;
  }

  async appendUsageEvent(
    input: AppendUsageEventRepoInput,
  ): Promise<LpBatchRoomUsageEventRecord> {
    const prisma = await this.db();
    const existing = await prisma.lpBatchRoomUsageEvent.findFirst({
      where: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
      },
    });
    if (existing) {
      return mapUsageEventRow(existing);
    }
    const row = await prisma.lpBatchRoomUsageEvent.create({
      data: {
        ...(input.id ? { id: input.id } : {}),
        teamId: input.teamId,
        runId: input.runId,
        actorId: input.actorId,
        eventType: input.eventType,
        units: input.units,
        idempotencyKey: input.idempotencyKey,
        eventHash: input.eventHash,
        metadataJson: input.metadataJson,
      },
    });
    return mapUsageEventRow(row);
  }

  async listUsageEvents(
    teamId: string,
    runId?: string,
  ): Promise<LpBatchRoomUsageEventRecord[]> {
    const prisma = await this.db();
    const where: Record<string, unknown> = { teamId };
    if (runId) {
      where.runId = runId;
    }
    const rows = await prisma.lpBatchRoomUsageEvent.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapUsageEventRow);
  }
}

/**
 * In-memory repository strictly for unit/integration tests.
 */
export class InMemoryLpBatchRoomsRepository implements LpBatchRoomsRepository {
  private readonly runs = new Map<string, LpBatchRoomRunRecord>();
  private readonly events = new Map<string, LpBatchRoomUsageEventRecord>();

  private cloneRun(run: LpBatchRoomRunRecord): LpBatchRoomRunRecord {
    return {
      ...run,
      lpAllocationsJson: run.lpAllocationsJson.map((a) => ({
        ...a,
        aclPermissions: [...a.aclPermissions],
      })),
      coverNotesJson: run.coverNotesJson.map((n) => ({ ...n })),
      committedAt: run.committedAt ? new Date(run.committedAt.getTime()) : null,
      deletedAt: run.deletedAt ? new Date(run.deletedAt.getTime()) : null,
      createdAt: new Date(run.createdAt.getTime()),
      updatedAt: new Date(run.updatedAt.getTime()),
    };
  }

  private cloneEvent(
    event: LpBatchRoomUsageEventRecord,
  ): LpBatchRoomUsageEventRecord {
    return {
      ...event,
      metadataJson: { ...event.metadataJson },
      createdAt: new Date(event.createdAt.getTime()),
    };
  }

  async createRun(input: CreateRunRepoInput): Promise<LpBatchRoomRunRecord> {
    if (input.idempotencyKey) {
      for (const existing of this.runs.values()) {
        if (
          existing.teamId === input.teamId &&
          existing.idempotencyKey === input.idempotencyKey &&
          existing.deletedAt === null
        ) {
          throw new Error(
            `Unique constraint violation on (teamId, idempotencyKey): ${input.idempotencyKey}`,
          );
        }
      }
    }
    const now = new Date();
    const record: LpBatchRoomRunRecord = {
      id: input.id ?? generateId("lpbr"),
      teamId: input.teamId,
      fundName: input.fundName,
      quarterLabel: input.quarterLabel,
      status: input.status,
      manifestChecksumHex: input.manifestChecksumHex,
      lpCount: input.lpCount,
      dryRunVerified: input.dryRunVerified,
      lpAllocationsJson: input.lpAllocationsJson.map((a) => ({
        ...a,
        aclPermissions: [...a.aclPermissions],
      })),
      coverNotesJson: input.coverNotesJson.map((n) => ({ ...n })),
      committedAt: input.committedAt ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.runs.set(record.id, record);
    return this.cloneRun(record);
  }

  async findRunById(
    teamId: string,
    runId: string,
  ): Promise<LpBatchRoomRunRecord | null> {
    const run = this.runs.get(runId);
    if (!run || run.teamId !== teamId || run.deletedAt !== null) {
      return null;
    }
    return this.cloneRun(run);
  }

  async findRunByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<LpBatchRoomRunRecord | null> {
    for (const run of this.runs.values()) {
      if (
        run.teamId === teamId &&
        run.idempotencyKey === idempotencyKey &&
        run.deletedAt === null
      ) {
        return this.cloneRun(run);
      }
    }
    return null;
  }

  async listRuns(filter: ListRunsRepoFilter): Promise<LpBatchRoomRunRecord[]> {
    const matches: LpBatchRoomRunRecord[] = [];
    for (const run of this.runs.values()) {
      if (run.teamId !== filter.teamId || run.deletedAt !== null) continue;
      if (filter.status && run.status !== filter.status) continue;
      if (filter.quarterLabel && run.quarterLabel !== filter.quarterLabel) {
        continue;
      }
      matches.push(this.cloneRun(run));
    }
    matches.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return matches.slice(0, filter.limit ?? 50);
  }

  async updateRunWithVersion(
    teamId: string,
    runId: string,
    expectedVersion: number,
    patch: UpdateRunRepoPatch,
  ): Promise<LpBatchRoomRunRecord | null> {
    const run = this.runs.get(runId);
    if (
      !run ||
      run.teamId !== teamId ||
      run.deletedAt !== null ||
      run.version !== expectedVersion
    ) {
      return null;
    }
    const updated: LpBatchRoomRunRecord = {
      ...run,
      status: patch.status ?? run.status,
      dryRunVerified: patch.dryRunVerified ?? run.dryRunVerified,
      coverNotesJson: patch.coverNotesJson
        ? patch.coverNotesJson.map((n) => ({ ...n }))
        : run.coverNotesJson,
      committedAt:
        patch.committedAt !== undefined ? patch.committedAt : run.committedAt,
      version: run.version + 1,
      updatedAt: new Date(),
    };
    this.runs.set(runId, updated);
    return this.cloneRun(updated);
  }

  async deleteRunCascade(teamId: string, runId: string): Promise<boolean> {
    const run = this.runs.get(runId);
    if (!run || run.teamId !== teamId) {
      return false;
    }
    this.runs.delete(runId);
    for (const [eventId, event] of this.events.entries()) {
      if (event.teamId === teamId && event.runId === runId) {
        this.events.delete(eventId);
      }
    }
    return true;
  }

  async appendUsageEvent(
    input: AppendUsageEventRepoInput,
  ): Promise<LpBatchRoomUsageEventRecord> {
    for (const existing of this.events.values()) {
      if (
        existing.teamId === input.teamId &&
        existing.idempotencyKey === input.idempotencyKey
      ) {
        return this.cloneEvent(existing);
      }
    }
    const record: LpBatchRoomUsageEventRecord = {
      id: input.id ?? generateId("lpbe"),
      teamId: input.teamId,
      runId: input.runId,
      actorId: input.actorId,
      eventType: input.eventType,
      units: input.units,
      idempotencyKey: input.idempotencyKey,
      eventHash: input.eventHash,
      metadataJson: { ...input.metadataJson },
      createdAt: new Date(),
    };
    this.events.set(record.id, record);
    return this.cloneEvent(record);
  }

  async listUsageEvents(
    teamId: string,
    runId?: string,
  ): Promise<LpBatchRoomUsageEventRecord[]> {
    const matches: LpBatchRoomUsageEventRecord[] = [];
    for (const event of this.events.values()) {
      if (event.teamId !== teamId) continue;
      if (runId && event.runId !== runId) continue;
      matches.push(this.cloneEvent(event));
    }
    matches.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return matches;
  }
}
