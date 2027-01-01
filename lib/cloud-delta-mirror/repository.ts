import { generateMirrorId } from "./crypto";
import type {
  CloudDeltaMirrorJobRecord,
  CloudDeltaMirrorRepository,
  CloudDeltaMirrorUsageEventRecord,
  CloudMirrorJobStatus,
  CloudMirrorProvider,
  CreateJobRepoData,
  CreateUsageEventRepoData,
  DependencyEdge,
  MaterialChangeFlag,
  UpdateJobRepoData,
} from "./types";

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function asMaterialChanges(value: unknown): MaterialChangeFlag[] {
  if (!Array.isArray(value)) return [];
  return value as MaterialChangeFlag[];
}

function asDependencyEdges(value: unknown): DependencyEdge[] {
  if (!Array.isArray(value)) return [];
  return value as DependencyEdge[];
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function mapJobRow(row: Record<string, unknown>): CloudDeltaMirrorJobRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    dataroomId: String(row.dataroomId),
    provider: row.provider as CloudMirrorProvider,
    sourceUri: String(row.sourceUri),
    oauthScopesJson: asStringArray(row.oauthScopesJson),
    status: row.status as CloudMirrorJobStatus,
    lastChecksumHex: String(row.lastChecksumHex),
    retryCount: Number(row.retryCount ?? 0),
    nextRetryAt: row.nextRetryAt ? new Date(String(row.nextRetryAt)) : null,
    materialChangesJson: asMaterialChanges(row.materialChangesJson),
    dependencyGraphJson: asDependencyEdges(row.dependencyGraphJson),
    idempotencyKey:
      typeof row.idempotencyKey === "string" ? row.idempotencyKey : null,
    version: Number(row.version ?? 1),
    deletedAt: row.deletedAt ? new Date(String(row.deletedAt)) : null,
    createdAt: new Date(String(row.createdAt ?? new Date().toISOString())),
    updatedAt: new Date(String(row.updatedAt ?? new Date().toISOString())),
  };
}

function mapUsageEventRow(
  row: Record<string, unknown>,
): CloudDeltaMirrorUsageEventRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    jobId: typeof row.jobId === "string" ? row.jobId : null,
    actorId: String(row.actorId),
    eventType: String(row.eventType),
    units: Number(row.units ?? 1),
    idempotencyKey: String(row.idempotencyKey),
    eventHash: String(row.eventHash),
    metadataJson: asRecord(row.metadataJson),
    createdAt: new Date(String(row.createdAt ?? new Date().toISOString())),
  };
}

interface PrismaLike {
  cloudDeltaMirrorJob: {
    create: (args: {
      data: Record<string, unknown>;
    }) => Promise<Record<string, unknown>>;
    findFirst: (args: {
      where: Record<string, unknown>;
    }) => Promise<Record<string, unknown> | null>;
    findMany: (args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, "asc" | "desc">;
    }) => Promise<Array<Record<string, unknown>>>;
    updateMany: (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => Promise<{ count: number }>;
    deleteMany: (args: {
      where: Record<string, unknown>;
    }) => Promise<{ count: number }>;
  };
  cloudDeltaMirrorUsageEvent: {
    create: (args: {
      data: Record<string, unknown>;
    }) => Promise<Record<string, unknown>>;
    findFirst: (args: {
      where: Record<string, unknown>;
    }) => Promise<Record<string, unknown> | null>;
    findMany: (args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, "asc" | "desc">;
    }) => Promise<Array<Record<string, unknown>>>;
  };
}

export class PrismaCloudDeltaMirrorRepository implements CloudDeltaMirrorRepository {
  private readonly injectedPrisma?: PrismaLike;

  constructor(prismaClient?: PrismaLike) {
    this.injectedPrisma = prismaClient;
  }

  private async getPrisma(): Promise<PrismaLike> {
    if (this.injectedPrisma) {
      return this.injectedPrisma;
    }
    const { default: prisma } = await import("@/lib/prisma");
    return prisma as unknown as PrismaLike;
  }

  async createJob(data: CreateJobRepoData): Promise<CloudDeltaMirrorJobRecord> {
    const prisma = await this.getPrisma();
    const row = await prisma.cloudDeltaMirrorJob.create({
      data: {
        ...(data.id ? { id: data.id } : {}),
        teamId: data.teamId,
        dataroomId: data.dataroomId,
        provider: data.provider,
        sourceUri: data.sourceUri,
        oauthScopesJson: data.oauthScopesJson,
        status: data.status,
        lastChecksumHex: data.lastChecksumHex,
        retryCount: data.retryCount,
        nextRetryAt: data.nextRetryAt,
        materialChangesJson: data.materialChangesJson,
        dependencyGraphJson: data.dependencyGraphJson,
        idempotencyKey: data.idempotencyKey,
        version: data.version,
      },
    });
    return mapJobRow(row);
  }

  async findJobById(
    teamId: string,
    jobId: string,
  ): Promise<CloudDeltaMirrorJobRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.cloudDeltaMirrorJob.findFirst({
      where: {
        id: jobId,
        teamId,
        deletedAt: null,
      },
    });
    return row ? mapJobRow(row) : null;
  }

  async findJobByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CloudDeltaMirrorJobRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.cloudDeltaMirrorJob.findFirst({
      where: {
        teamId,
        idempotencyKey,
        deletedAt: null,
      },
    });
    return row ? mapJobRow(row) : null;
  }

  async listJobs(teamId: string): Promise<CloudDeltaMirrorJobRecord[]> {
    const prisma = await this.getPrisma();
    const rows = await prisma.cloudDeltaMirrorJob.findMany({
      where: {
        teamId,
        deletedAt: null,
      },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapJobRow);
  }

  async updateJobWithVersion(
    teamId: string,
    jobId: string,
    expectedVersion: number,
    data: UpdateJobRepoData,
  ): Promise<CloudDeltaMirrorJobRecord | null> {
    const prisma = await this.getPrisma();
    const result = await prisma.cloudDeltaMirrorJob.updateMany({
      where: {
        id: jobId,
        teamId,
        version: expectedVersion,
        deletedAt: null,
      },
      data: {
        ...(data.oauthScopesJson !== undefined
          ? { oauthScopesJson: data.oauthScopesJson }
          : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.lastChecksumHex !== undefined
          ? { lastChecksumHex: data.lastChecksumHex }
          : {}),
        ...(data.retryCount !== undefined
          ? { retryCount: data.retryCount }
          : {}),
        ...(data.nextRetryAt !== undefined
          ? { nextRetryAt: data.nextRetryAt }
          : {}),
        ...(data.materialChangesJson !== undefined
          ? { materialChangesJson: data.materialChangesJson }
          : {}),
        ...(data.dependencyGraphJson !== undefined
          ? { dependencyGraphJson: data.dependencyGraphJson }
          : {}),
        ...(data.deletedAt !== undefined ? { deletedAt: data.deletedAt } : {}),
        version: data.version,
      },
    });
    if (result.count === 0) {
      return null;
    }
    const updated = await prisma.cloudDeltaMirrorJob.findFirst({
      where: {
        id: jobId,
        teamId,
        deletedAt: null,
      },
    });
    return updated ? mapJobRow(updated) : null;
  }

  async deleteJobCascade(teamId: string, jobId: string): Promise<boolean> {
    const prisma = await this.getPrisma();
    const result = await prisma.cloudDeltaMirrorJob.deleteMany({
      where: {
        id: jobId,
        teamId,
        deletedAt: null,
      },
    });
    return result.count > 0;
  }

  async appendUsageEvent(
    data: CreateUsageEventRepoData,
  ): Promise<CloudDeltaMirrorUsageEventRecord> {
    const prisma = await this.getPrisma();
    const row = await prisma.cloudDeltaMirrorUsageEvent.create({
      data: {
        ...(data.id ? { id: data.id } : {}),
        teamId: data.teamId,
        jobId: data.jobId,
        actorId: data.actorId,
        eventType: data.eventType,
        units: data.units,
        idempotencyKey: data.idempotencyKey,
        eventHash: data.eventHash,
        metadataJson: data.metadataJson,
      },
    });
    return mapUsageEventRow(row);
  }

  async findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CloudDeltaMirrorUsageEventRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.cloudDeltaMirrorUsageEvent.findFirst({
      where: { teamId, idempotencyKey },
    });
    return row ? mapUsageEventRow(row) : null;
  }

  async listUsageEvents(
    teamId: string,
    jobId?: string,
  ): Promise<CloudDeltaMirrorUsageEventRecord[]> {
    const prisma = await this.getPrisma();
    const rows = await prisma.cloudDeltaMirrorUsageEvent.findMany({
      where: {
        teamId,
        ...(jobId ? { jobId } : {}),
      },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapUsageEventRow);
  }
}

/**
 * In-memory repository for unit tests ONLY.
 */
export class InMemoryCloudDeltaMirrorRepository implements CloudDeltaMirrorRepository {
  private readonly jobs = new Map<string, CloudDeltaMirrorJobRecord>();
  private readonly usageEvents = new Map<
    string,
    CloudDeltaMirrorUsageEventRecord
  >();
  private readonly deletedJobIds = new Set<string>();

  private cloneJob(job: CloudDeltaMirrorJobRecord): CloudDeltaMirrorJobRecord {
    return {
      ...job,
      oauthScopesJson: [...job.oauthScopesJson],
      materialChangesJson: job.materialChangesJson.map((m) => ({ ...m })),
      dependencyGraphJson: job.dependencyGraphJson.map((e) => ({ ...e })),
      nextRetryAt: job.nextRetryAt ? new Date(job.nextRetryAt.getTime()) : null,
      deletedAt: job.deletedAt ? new Date(job.deletedAt.getTime()) : null,
      createdAt: new Date(job.createdAt.getTime()),
      updatedAt: new Date(job.updatedAt.getTime()),
    };
  }

  private cloneEvent(
    event: CloudDeltaMirrorUsageEventRecord,
  ): CloudDeltaMirrorUsageEventRecord {
    return {
      ...event,
      metadataJson: { ...event.metadataJson },
      createdAt: new Date(event.createdAt.getTime()),
    };
  }

  async createJob(data: CreateJobRepoData): Promise<CloudDeltaMirrorJobRecord> {
    if (data.idempotencyKey) {
      for (const existing of this.jobs.values()) {
        if (
          existing.teamId === data.teamId &&
          existing.idempotencyKey === data.idempotencyKey
        ) {
          throw new Error(
            "Unique constraint violation on [teamId, idempotencyKey]",
          );
        }
      }
    }
    const now = new Date();
    const record: CloudDeltaMirrorJobRecord = {
      id: data.id ?? generateMirrorId(),
      teamId: data.teamId,
      dataroomId: data.dataroomId,
      provider: data.provider,
      sourceUri: data.sourceUri,
      oauthScopesJson: [...data.oauthScopesJson],
      status: data.status,
      lastChecksumHex: data.lastChecksumHex,
      retryCount: data.retryCount,
      nextRetryAt: data.nextRetryAt
        ? new Date(data.nextRetryAt.getTime())
        : null,
      materialChangesJson: data.materialChangesJson.map((m) => ({ ...m })),
      dependencyGraphJson: data.dependencyGraphJson.map((e) => ({ ...e })),
      idempotencyKey: data.idempotencyKey,
      version: data.version,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(record.id, record);
    return this.cloneJob(record);
  }

  async findJobById(
    teamId: string,
    jobId: string,
  ): Promise<CloudDeltaMirrorJobRecord | null> {
    if (this.deletedJobIds.has(jobId)) return null;
    const job = this.jobs.get(jobId);
    if (!job || job.teamId !== teamId || job.deletedAt !== null) return null;
    return this.cloneJob(job);
  }

  async findJobByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CloudDeltaMirrorJobRecord | null> {
    for (const job of this.jobs.values()) {
      if (
        !this.deletedJobIds.has(job.id) &&
        job.teamId === teamId &&
        job.idempotencyKey === idempotencyKey &&
        job.deletedAt === null
      ) {
        return this.cloneJob(job);
      }
    }
    return null;
  }

  async listJobs(teamId: string): Promise<CloudDeltaMirrorJobRecord[]> {
    const out: CloudDeltaMirrorJobRecord[] = [];
    for (const job of this.jobs.values()) {
      if (
        !this.deletedJobIds.has(job.id) &&
        job.teamId === teamId &&
        job.deletedAt === null
      ) {
        out.push(this.cloneJob(job));
      }
    }
    out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return out;
  }

  async updateJobWithVersion(
    teamId: string,
    jobId: string,
    expectedVersion: number,
    data: UpdateJobRepoData,
  ): Promise<CloudDeltaMirrorJobRecord | null> {
    if (this.deletedJobIds.has(jobId)) return null;
    const existing = this.jobs.get(jobId);
    if (
      !existing ||
      existing.teamId !== teamId ||
      existing.deletedAt !== null ||
      existing.version !== expectedVersion
    ) {
      return null;
    }
    const updated: CloudDeltaMirrorJobRecord = {
      ...existing,
      oauthScopesJson:
        data.oauthScopesJson !== undefined
          ? [...data.oauthScopesJson]
          : existing.oauthScopesJson,
      status: data.status !== undefined ? data.status : existing.status,
      lastChecksumHex:
        data.lastChecksumHex !== undefined
          ? data.lastChecksumHex
          : existing.lastChecksumHex,
      retryCount:
        data.retryCount !== undefined ? data.retryCount : existing.retryCount,
      nextRetryAt:
        data.nextRetryAt !== undefined
          ? data.nextRetryAt
            ? new Date(data.nextRetryAt.getTime())
            : null
          : existing.nextRetryAt,
      materialChangesJson:
        data.materialChangesJson !== undefined
          ? data.materialChangesJson.map((m) => ({ ...m }))
          : existing.materialChangesJson,
      dependencyGraphJson:
        data.dependencyGraphJson !== undefined
          ? data.dependencyGraphJson.map((e) => ({ ...e }))
          : existing.dependencyGraphJson,
      deletedAt:
        data.deletedAt !== undefined ? data.deletedAt : existing.deletedAt,
      version: data.version,
      updatedAt: new Date(),
    };
    this.jobs.set(jobId, updated);
    return this.cloneJob(updated);
  }

  async deleteJobCascade(teamId: string, jobId: string): Promise<boolean> {
    const existing = this.jobs.get(jobId);
    if (
      !existing ||
      existing.teamId !== teamId ||
      existing.deletedAt !== null
    ) {
      return false;
    }
    this.jobs.delete(jobId);
    this.deletedJobIds.add(jobId);
    // Cascade delete job-scoped usage events (matching Prisma onDelete: Cascade)
    for (const [eventId, event] of this.usageEvents.entries()) {
      if (event.teamId === teamId && event.jobId === jobId) {
        this.usageEvents.delete(eventId);
      }
    }
    return true;
  }

  async appendUsageEvent(
    data: CreateUsageEventRepoData,
  ): Promise<CloudDeltaMirrorUsageEventRecord> {
    for (const existing of this.usageEvents.values()) {
      if (
        existing.teamId === data.teamId &&
        existing.idempotencyKey === data.idempotencyKey
      ) {
        throw new Error(
          "Unique constraint violation on [teamId, idempotencyKey]",
        );
      }
    }
    const record: CloudDeltaMirrorUsageEventRecord = {
      id: data.id ?? generateMirrorId(),
      teamId: data.teamId,
      jobId: data.jobId,
      actorId: data.actorId,
      eventType: data.eventType,
      units: data.units,
      idempotencyKey: data.idempotencyKey,
      eventHash: data.eventHash,
      metadataJson: { ...data.metadataJson },
      createdAt: new Date(),
    };
    this.usageEvents.set(record.id, record);
    return this.cloneEvent(record);
  }

  async findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CloudDeltaMirrorUsageEventRecord | null> {
    for (const event of this.usageEvents.values()) {
      if (event.teamId === teamId && event.idempotencyKey === idempotencyKey) {
        return this.cloneEvent(event);
      }
    }
    return null;
  }

  async listUsageEvents(
    teamId: string,
    jobId?: string,
  ): Promise<CloudDeltaMirrorUsageEventRecord[]> {
    const out: CloudDeltaMirrorUsageEventRecord[] = [];
    for (const event of this.usageEvents.values()) {
      if (event.teamId === teamId && (!jobId || event.jobId === jobId)) {
        out.push(this.cloneEvent(event));
      }
    }
    out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return out;
  }
}
