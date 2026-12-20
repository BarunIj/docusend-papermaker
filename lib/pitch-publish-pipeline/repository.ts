import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type {
  CreatePipelineData,
  CreateUsageEventData,
  PitchPublishPipelineRecord,
  PitchPublishRepository,
  PitchPublishUsageEventRecord,
  UpdatePipelineOptimisticData,
} from "./types";
import { PitchPublishPipelineError } from "./types";

/**
 * Production PostgreSQL repository backed by Prisma.
 * Lazily imports `@/lib/prisma` so tests can import service/types without opening DB connections.
 */
export class PrismaPitchPublishRepository implements PitchPublishRepository {
  private async getPrisma() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma;
  }

  async listByTeam(
    teamId: string,
    options?: { dataroomId?: string; status?: string; limit?: number },
  ): Promise<PitchPublishPipelineRecord[]> {
    const prisma = await this.getPrisma();
    const rows = await prisma.pitchPublishPipeline.findMany({
      where: {
        teamId,
        deletedAt: null,
        ...(options?.dataroomId ? { dataroomId: options.dataroomId } : {}),
        ...(options?.status ? { status: options.status } : {}),
      },
      orderBy: { updatedAt: "desc" },
      take: options?.limit ?? 50,
    });
    return rows as unknown as PitchPublishPipelineRecord[];
  }

  async findById(
    teamId: string,
    id: string,
    options?: { includeDeleted?: boolean },
  ): Promise<PitchPublishPipelineRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.pitchPublishPipeline.findFirst({
      where: {
        id,
        teamId,
        ...(options?.includeDeleted ? {} : { deletedAt: null }),
      },
    });
    return (row as unknown as PitchPublishPipelineRecord) ?? null;
  }

  async findBySlug(
    teamId: string,
    linkSlug: string,
    options?: { includeDeleted?: boolean },
  ): Promise<PitchPublishPipelineRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.pitchPublishPipeline.findUnique({
      where: {
        teamId_linkSlug: { teamId, linkSlug },
      },
    });
    if (!row) return null;
    if (!options?.includeDeleted && row.deletedAt !== null) return null;
    return row as unknown as PitchPublishPipelineRecord;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PitchPublishPipelineRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.pitchPublishPipeline.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return (row as unknown as PitchPublishPipelineRecord) ?? null;
  }

  async createPipeline(
    data: CreatePipelineData,
  ): Promise<PitchPublishPipelineRecord> {
    const prisma = await this.getPrisma();
    const created = await prisma.pitchPublishPipeline.create({
      data: {
        teamId: data.teamId,
        dataroomId: data.dataroomId,
        linkSlug: data.linkSlug,
        title: data.title,
        sourceTool: data.sourceTool,
        status: data.status,
        activeRevision: data.activeRevision,
        bundleChecksumHex: data.bundleChecksumHex,
        teaserSummary: data.teaserSummary,
        revisionHistoryJson:
          data.revisionHistoryJson as unknown as Prisma.InputJsonValue,
        idempotencyKey: data.idempotencyKey,
        version: 1,
      },
    });
    return created as unknown as PitchPublishPipelineRecord;
  }

  async updatePipelineWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdatePipelineOptimisticData,
  ): Promise<PitchPublishPipelineRecord | null> {
    const prisma = await this.getPrisma();
    const updateData: Prisma.PitchPublishPipelineUpdateManyMutationInput = {
      version: { increment: 1 },
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.sourceTool !== undefined ? { sourceTool: data.sourceTool } : {}),
      ...(data.status !== undefined ? { status: data.status } : {}),
      ...(data.activeRevision !== undefined
        ? { activeRevision: data.activeRevision }
        : {}),
      ...(data.bundleChecksumHex !== undefined
        ? { bundleChecksumHex: data.bundleChecksumHex }
        : {}),
      ...(data.teaserSummary !== undefined
        ? { teaserSummary: data.teaserSummary }
        : {}),
      ...(data.revisionHistoryJson !== undefined
        ? {
            revisionHistoryJson:
              data.revisionHistoryJson as unknown as Prisma.InputJsonValue,
          }
        : {}),
      ...(data.idempotencyKey !== undefined
        ? { idempotencyKey: data.idempotencyKey }
        : {}),
    };

    const result = await prisma.pitchPublishPipeline.updateMany({
      where: {
        id,
        teamId,
        version: expectedVersion,
        deletedAt: null,
      },
      data: updateData,
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(teamId, id);
  }

  async recordUsageEvent(
    data: CreateUsageEventData,
  ): Promise<PitchPublishUsageEventRecord> {
    const prisma = await this.getPrisma();
    const created = await prisma.pitchPublishUsageEvent.create({
      data: {
        teamId: data.teamId,
        pipelineId: data.pipelineId,
        actorId: data.actorId,
        eventType: data.eventType,
        units: data.units,
        idempotencyKey: data.idempotencyKey,
        eventHash: data.eventHash,
        metadataJson: data.metadataJson as unknown as Prisma.InputJsonValue,
      },
    });
    return created as unknown as PitchPublishUsageEventRecord;
  }

  async findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PitchPublishUsageEventRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.pitchPublishUsageEvent.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return (row as unknown as PitchPublishUsageEventRecord) ?? null;
  }

  async listUsageEventsByPipeline(
    teamId: string,
    pipelineId: string,
  ): Promise<PitchPublishUsageEventRecord[]> {
    const prisma = await this.getPrisma();
    const rows = await prisma.pitchPublishUsageEvent.findMany({
      where: { teamId, pipelineId },
      orderBy: { createdAt: "desc" },
    });
    return rows as unknown as PitchPublishUsageEventRecord[];
  }

  async cascadeDeletePipeline(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<{ deleted: boolean; purgedUsageEvents: number; reason?: string }> {
    const prisma = await this.getPrisma();
    return prisma.$transaction(async (tx) => {
      const existing = await tx.pitchPublishPipeline.findFirst({
        where: { id, teamId, deletedAt: null },
        select: { id: true, version: true },
      });
      if (!existing) {
        return { deleted: false, purgedUsageEvents: 0, reason: "NOT_FOUND" };
      }
      if (
        expectedVersion !== undefined &&
        existing.version !== expectedVersion
      ) {
        return {
          deleted: false,
          purgedUsageEvents: 0,
          reason: "VERSION_CONFLICT",
        };
      }
      const deletedEvents = await tx.pitchPublishUsageEvent.deleteMany({
        where: { teamId, pipelineId: id },
      });
      // Hard delete guarantees no resurrection via linkSlug/idempotency reuse while cascading usage records.
      await tx.pitchPublishPipeline.delete({
        where: { id },
      });
      return { deleted: true, purgedUsageEvents: deletedEvents.count };
    });
  }
}

/**
 * In-memory repository strictly for unit/integration tests.
 */
export class InMemoryPitchPublishRepository implements PitchPublishRepository {
  private readonly pipelines = new Map<string, PitchPublishPipelineRecord>();
  private readonly usageEvents = new Map<
    string,
    PitchPublishUsageEventRecord
  >();

  async listByTeam(
    teamId: string,
    options?: { dataroomId?: string; status?: string; limit?: number },
  ): Promise<PitchPublishPipelineRecord[]> {
    const results: PitchPublishPipelineRecord[] = [];
    for (const row of this.pipelines.values()) {
      if (row.teamId !== teamId) continue;
      if (row.deletedAt !== null) continue;
      if (options?.dataroomId && row.dataroomId !== options.dataroomId) {
        continue;
      }
      if (options?.status && row.status !== options.status) continue;
      results.push(this.clonePipeline(row));
    }
    results.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    return results.slice(0, options?.limit ?? 50);
  }

  async findById(
    teamId: string,
    id: string,
    options?: { includeDeleted?: boolean },
  ): Promise<PitchPublishPipelineRecord | null> {
    const row = this.pipelines.get(id);
    if (!row || row.teamId !== teamId) return null;
    if (!options?.includeDeleted && row.deletedAt !== null) return null;
    return this.clonePipeline(row);
  }

  async findBySlug(
    teamId: string,
    linkSlug: string,
    options?: { includeDeleted?: boolean },
  ): Promise<PitchPublishPipelineRecord | null> {
    for (const row of this.pipelines.values()) {
      if (row.teamId !== teamId || row.linkSlug !== linkSlug) continue;
      if (!options?.includeDeleted && row.deletedAt !== null) return null;
      return this.clonePipeline(row);
    }
    return null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PitchPublishPipelineRecord | null> {
    for (const row of this.pipelines.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return this.clonePipeline(row);
      }
    }
    return null;
  }

  async createPipeline(
    data: CreatePipelineData,
  ): Promise<PitchPublishPipelineRecord> {
    for (const row of this.pipelines.values()) {
      if (row.teamId === data.teamId && row.linkSlug === data.linkSlug) {
        throw new PitchPublishPipelineError(
          409,
          "DUPLICATE_LINK_SLUG",
          `A pipeline with linkSlug "${data.linkSlug}" already exists for this team.`,
        );
      }
      if (
        data.idempotencyKey &&
        row.teamId === data.teamId &&
        row.idempotencyKey === data.idempotencyKey
      ) {
        throw new PitchPublishPipelineError(
          409,
          "DUPLICATE_IDEMPOTENCY_KEY",
          `Duplicate idempotencyKey "${data.idempotencyKey}".`,
        );
      }
    }
    const now = new Date();
    const record: PitchPublishPipelineRecord = {
      id: `ppl_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      teamId: data.teamId,
      dataroomId: data.dataroomId,
      linkSlug: data.linkSlug,
      title: data.title,
      sourceTool: data.sourceTool,
      status: data.status,
      activeRevision: data.activeRevision,
      bundleChecksumHex: data.bundleChecksumHex,
      teaserSummary: data.teaserSummary,
      revisionHistoryJson: structuredClone(data.revisionHistoryJson),
      idempotencyKey: data.idempotencyKey,
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.pipelines.set(record.id, record);
    return this.clonePipeline(record);
  }

  async updatePipelineWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdatePipelineOptimisticData,
  ): Promise<PitchPublishPipelineRecord | null> {
    const existing = this.pipelines.get(id);
    if (
      !existing ||
      existing.teamId !== teamId ||
      existing.deletedAt !== null
    ) {
      return null;
    }
    if (existing.version !== expectedVersion) {
      return null;
    }
    const updated: PitchPublishPipelineRecord = {
      ...existing,
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.sourceTool !== undefined ? { sourceTool: data.sourceTool } : {}),
      ...(data.status !== undefined ? { status: data.status } : {}),
      ...(data.activeRevision !== undefined
        ? { activeRevision: data.activeRevision }
        : {}),
      ...(data.bundleChecksumHex !== undefined
        ? { bundleChecksumHex: data.bundleChecksumHex }
        : {}),
      ...(data.teaserSummary !== undefined
        ? { teaserSummary: data.teaserSummary }
        : {}),
      ...(data.revisionHistoryJson !== undefined
        ? { revisionHistoryJson: structuredClone(data.revisionHistoryJson) }
        : {}),
      ...(data.idempotencyKey !== undefined
        ? { idempotencyKey: data.idempotencyKey }
        : {}),
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.pipelines.set(id, updated);
    return this.clonePipeline(updated);
  }

  async recordUsageEvent(
    data: CreateUsageEventData,
  ): Promise<PitchPublishUsageEventRecord> {
    for (const evt of this.usageEvents.values()) {
      if (
        evt.teamId === data.teamId &&
        evt.idempotencyKey === data.idempotencyKey
      ) {
        return this.cloneUsageEvent(evt);
      }
    }
    const record: PitchPublishUsageEventRecord = {
      id: `evt_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      teamId: data.teamId,
      pipelineId: data.pipelineId,
      actorId: data.actorId,
      eventType: data.eventType,
      units: data.units,
      idempotencyKey: data.idempotencyKey,
      eventHash: data.eventHash,
      metadataJson: structuredClone(data.metadataJson),
      createdAt: new Date(),
    };
    this.usageEvents.set(record.id, record);
    return this.cloneUsageEvent(record);
  }

  async findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PitchPublishUsageEventRecord | null> {
    for (const evt of this.usageEvents.values()) {
      if (evt.teamId === teamId && evt.idempotencyKey === idempotencyKey) {
        return this.cloneUsageEvent(evt);
      }
    }
    return null;
  }

  async listUsageEventsByPipeline(
    teamId: string,
    pipelineId: string,
  ): Promise<PitchPublishUsageEventRecord[]> {
    const out: PitchPublishUsageEventRecord[] = [];
    for (const evt of this.usageEvents.values()) {
      if (evt.teamId === teamId && evt.pipelineId === pipelineId) {
        out.push(this.cloneUsageEvent(evt));
      }
    }
    out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return out;
  }

  async cascadeDeletePipeline(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<{ deleted: boolean; purgedUsageEvents: number; reason?: string }> {
    const existing = this.pipelines.get(id);
    if (
      !existing ||
      existing.teamId !== teamId ||
      existing.deletedAt !== null
    ) {
      return { deleted: false, purgedUsageEvents: 0, reason: "NOT_FOUND" };
    }
    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      return {
        deleted: false,
        purgedUsageEvents: 0,
        reason: "VERSION_CONFLICT",
      };
    }
    let purgedUsageEvents = 0;
    for (const [eventId, evt] of this.usageEvents.entries()) {
      if (evt.teamId === teamId && evt.pipelineId === id) {
        this.usageEvents.delete(eventId);
        purgedUsageEvents += 1;
      }
    }
    this.pipelines.delete(id);
    return { deleted: true, purgedUsageEvents };
  }

  private clonePipeline(
    row: PitchPublishPipelineRecord,
  ): PitchPublishPipelineRecord {
    return {
      ...row,
      revisionHistoryJson: structuredClone(row.revisionHistoryJson),
      createdAt: new Date(row.createdAt.getTime()),
      updatedAt: new Date(row.updatedAt.getTime()),
      deletedAt: row.deletedAt ? new Date(row.deletedAt.getTime()) : null,
    };
  }

  private cloneUsageEvent(
    evt: PitchPublishUsageEventRecord,
  ): PitchPublishUsageEventRecord {
    return {
      ...evt,
      metadataJson: structuredClone(evt.metadataJson),
      createdAt: new Date(evt.createdAt.getTime()),
    };
  }
}
