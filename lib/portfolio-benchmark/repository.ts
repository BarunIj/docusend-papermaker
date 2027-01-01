import { randomUUID } from "node:crypto";

import type {
  CohortStatus,
  FundingStage,
  ListCohortsFilter,
  PortfolioBenchmarkCohortRecord,
  PortfolioBenchmarkUsageEventRecord,
  UsageEventType,
} from "./types";

export interface CreateCohortData {
  teamId: string;
  cohortName: string;
  fundingStage: FundingStage;
  sector: string;
  sampleSizeK: number;
  kAnonymityMin: number;
  status: CohortStatus;
  medianSlideCount: number;
  medianDwellSeconds: number;
  p75DwellSeconds: number;
  closeRatePct: number;
  benchmarkMetricsJson: Record<string, unknown>;
  cohortDigestHex: string;
  idempotencyKey: string | null;
}

export interface UpdateCohortPatch {
  cohortName?: string;
  fundingStage?: FundingStage;
  sector?: string;
  sampleSizeK?: number;
  status?: CohortStatus;
  medianSlideCount?: number;
  medianDwellSeconds?: number;
  p75DwellSeconds?: number;
  closeRatePct?: number;
  benchmarkMetricsJson?: Record<string, unknown>;
  cohortDigestHex?: string;
}

export interface CreateUsageEventData {
  teamId: string;
  cohortId: string | null;
  actorId: string;
  eventType: UsageEventType;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
}

export interface PortfolioBenchmarkRepository {
  createCohort(data: CreateCohortData): Promise<PortfolioBenchmarkCohortRecord>;
  findCohortById(
    teamId: string,
    id: string,
    options?: { includeDeleted?: boolean },
  ): Promise<PortfolioBenchmarkCohortRecord | null>;
  findCohortByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PortfolioBenchmarkCohortRecord | null>;
  listCohorts(
    filter: ListCohortsFilter,
  ): Promise<PortfolioBenchmarkCohortRecord[]>;
  updateCohort(
    teamId: string,
    id: string,
    expectedVersion: number,
    patch: UpdateCohortPatch,
  ): Promise<PortfolioBenchmarkCohortRecord | null>;
  deleteCohortCascade(teamId: string, id: string): Promise<boolean>;
  recordUsageEvent(
    data: CreateUsageEventData,
  ): Promise<PortfolioBenchmarkUsageEventRecord>;
  listUsageEvents(
    teamId: string,
    cohortId?: string,
  ): Promise<PortfolioBenchmarkUsageEventRecord[]>;
}

function asJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function mapCohortRow(
  row: Record<string, unknown>,
): PortfolioBenchmarkCohortRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    cohortName: String(row.cohortName),
    fundingStage: String(row.fundingStage) as FundingStage,
    sector: String(row.sector),
    sampleSizeK: Number(row.sampleSizeK),
    kAnonymityMin: Number(row.kAnonymityMin),
    status: String(row.status) as CohortStatus,
    medianSlideCount: Number(row.medianSlideCount),
    medianDwellSeconds: Number(row.medianDwellSeconds),
    p75DwellSeconds: Number(row.p75DwellSeconds),
    closeRatePct: Number(row.closeRatePct),
    benchmarkMetricsJson: asJsonObject(row.benchmarkMetricsJson),
    cohortDigestHex: String(row.cohortDigestHex),
    idempotencyKey:
      row.idempotencyKey === null || row.idempotencyKey === undefined
        ? null
        : String(row.idempotencyKey),
    version: Number(row.version),
    deletedAt: row.deletedAt ? new Date(row.deletedAt as string | Date) : null,
    createdAt: new Date(row.createdAt as string | Date),
    updatedAt: new Date(row.updatedAt as string | Date),
  };
}

function mapUsageEventRow(
  row: Record<string, unknown>,
): PortfolioBenchmarkUsageEventRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    cohortId:
      row.cohortId === null || row.cohortId === undefined
        ? null
        : String(row.cohortId),
    actorId: String(row.actorId),
    eventType: String(row.eventType) as UsageEventType,
    units: Number(row.units),
    idempotencyKey: String(row.idempotencyKey),
    eventHash: String(row.eventHash),
    metadataJson: asJsonObject(row.metadataJson),
    createdAt: new Date(row.createdAt as string | Date),
  };
}

async function getPrisma() {
  const { default: prisma } = await import("@/lib/prisma");
  return prisma;
}

/**
 * Production PostgreSQL repository backed by Prisma models
 * `portfolioBenchmarkCohort` and `portfolioBenchmarkUsageEvent`.
 */
export class PrismaPortfolioBenchmarkRepository implements PortfolioBenchmarkRepository {
  async createCohort(
    data: CreateCohortData,
  ): Promise<PortfolioBenchmarkCohortRecord> {
    const prisma = await getPrisma();
    const row = await prisma.portfolioBenchmarkCohort.create({
      data: {
        teamId: data.teamId,
        cohortName: data.cohortName,
        fundingStage: data.fundingStage,
        sector: data.sector,
        sampleSizeK: data.sampleSizeK,
        kAnonymityMin: data.kAnonymityMin,
        status: data.status,
        medianSlideCount: data.medianSlideCount,
        medianDwellSeconds: data.medianDwellSeconds,
        p75DwellSeconds: data.p75DwellSeconds,
        closeRatePct: data.closeRatePct,
        benchmarkMetricsJson: data.benchmarkMetricsJson as never,
        cohortDigestHex: data.cohortDigestHex,
        idempotencyKey: data.idempotencyKey,
        version: 1,
      },
    });
    return mapCohortRow(row as unknown as Record<string, unknown>);
  }

  async findCohortById(
    teamId: string,
    id: string,
    options?: { includeDeleted?: boolean },
  ): Promise<PortfolioBenchmarkCohortRecord | null> {
    const prisma = await getPrisma();
    const row = await prisma.portfolioBenchmarkCohort.findFirst({
      where: {
        id,
        teamId,
        ...(options?.includeDeleted ? {} : { deletedAt: null }),
      },
    });
    return row ? mapCohortRow(row as unknown as Record<string, unknown>) : null;
  }

  async findCohortByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PortfolioBenchmarkCohortRecord | null> {
    const prisma = await getPrisma();
    const row = await prisma.portfolioBenchmarkCohort.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapCohortRow(row as unknown as Record<string, unknown>) : null;
  }

  async listCohorts(
    filter: ListCohortsFilter,
  ): Promise<PortfolioBenchmarkCohortRecord[]> {
    const prisma = await getPrisma();
    const rows = await prisma.portfolioBenchmarkCohort.findMany({
      where: {
        teamId: filter.teamId,
        ...(filter.fundingStage ? { fundingStage: filter.fundingStage } : {}),
        ...(filter.sector ? { sector: filter.sector } : {}),
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.includeDeleted ? {} : { deletedAt: null }),
      },
      orderBy: { createdAt: "desc" },
    });
    return rows.map((row) =>
      mapCohortRow(row as unknown as Record<string, unknown>),
    );
  }

  async updateCohort(
    teamId: string,
    id: string,
    expectedVersion: number,
    patch: UpdateCohortPatch,
  ): Promise<PortfolioBenchmarkCohortRecord | null> {
    const prisma = await getPrisma();
    const updated = await prisma.portfolioBenchmarkCohort.updateMany({
      where: {
        id,
        teamId,
        version: expectedVersion,
        deletedAt: null,
      },
      data: {
        ...(patch.cohortName !== undefined
          ? { cohortName: patch.cohortName }
          : {}),
        ...(patch.fundingStage !== undefined
          ? { fundingStage: patch.fundingStage }
          : {}),
        ...(patch.sector !== undefined ? { sector: patch.sector } : {}),
        ...(patch.sampleSizeK !== undefined
          ? { sampleSizeK: patch.sampleSizeK }
          : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.medianSlideCount !== undefined
          ? { medianSlideCount: patch.medianSlideCount }
          : {}),
        ...(patch.medianDwellSeconds !== undefined
          ? { medianDwellSeconds: patch.medianDwellSeconds }
          : {}),
        ...(patch.p75DwellSeconds !== undefined
          ? { p75DwellSeconds: patch.p75DwellSeconds }
          : {}),
        ...(patch.closeRatePct !== undefined
          ? { closeRatePct: patch.closeRatePct }
          : {}),
        ...(patch.benchmarkMetricsJson !== undefined
          ? { benchmarkMetricsJson: patch.benchmarkMetricsJson as never }
          : {}),
        ...(patch.cohortDigestHex !== undefined
          ? { cohortDigestHex: patch.cohortDigestHex }
          : {}),
        version: { increment: 1 },
      },
    });
    if (updated.count === 0) {
      return null;
    }
    return this.findCohortById(teamId, id);
  }

  async deleteCohortCascade(teamId: string, id: string): Promise<boolean> {
    const prisma = await getPrisma();
    const existing = await prisma.portfolioBenchmarkCohort.findFirst({
      where: { id, teamId },
      select: { id: true },
    });
    if (!existing) {
      return false;
    }
    // Delete cohort directly; Prisma schema enforces onDelete: Cascade on usageEvents.
    await prisma.portfolioBenchmarkCohort.delete({
      where: { id: existing.id },
    });
    return true;
  }

  async recordUsageEvent(
    data: CreateUsageEventData,
  ): Promise<PortfolioBenchmarkUsageEventRecord> {
    const prisma = await getPrisma();
    const existing = await prisma.portfolioBenchmarkUsageEvent.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId: data.teamId,
          idempotencyKey: data.idempotencyKey,
        },
      },
    });
    if (existing) {
      return mapUsageEventRow(existing as unknown as Record<string, unknown>);
    }
    const created = await prisma.portfolioBenchmarkUsageEvent.create({
      data: {
        teamId: data.teamId,
        cohortId: data.cohortId,
        actorId: data.actorId,
        eventType: data.eventType,
        units: data.units,
        idempotencyKey: data.idempotencyKey,
        eventHash: data.eventHash,
        metadataJson: data.metadataJson as never,
      },
    });
    return mapUsageEventRow(created as unknown as Record<string, unknown>);
  }

  async listUsageEvents(
    teamId: string,
    cohortId?: string,
  ): Promise<PortfolioBenchmarkUsageEventRecord[]> {
    const prisma = await getPrisma();
    const rows = await prisma.portfolioBenchmarkUsageEvent.findMany({
      where: {
        teamId,
        ...(cohortId ? { cohortId } : {}),
      },
      orderBy: { createdAt: "desc" },
    });
    return rows.map((row) =>
      mapUsageEventRow(row as unknown as Record<string, unknown>),
    );
  }
}

/**
 * Deterministic in-memory repository for unit/integration tests only.
 */
export class InMemoryPortfolioBenchmarkRepository implements PortfolioBenchmarkRepository {
  private readonly cohorts = new Map<string, PortfolioBenchmarkCohortRecord>();
  private readonly usageEvents = new Map<
    string,
    PortfolioBenchmarkUsageEventRecord
  >();

  async createCohort(
    data: CreateCohortData,
  ): Promise<PortfolioBenchmarkCohortRecord> {
    if (data.idempotencyKey) {
      const existing = await this.findCohortByIdempotencyKey(
        data.teamId,
        data.idempotencyKey,
      );
      if (existing) {
        return structuredClone(existing);
      }
    }
    const now = new Date();
    const record: PortfolioBenchmarkCohortRecord = {
      id: `pbc_${randomUUID()}`,
      teamId: data.teamId,
      cohortName: data.cohortName,
      fundingStage: data.fundingStage,
      sector: data.sector,
      sampleSizeK: data.sampleSizeK,
      kAnonymityMin: data.kAnonymityMin,
      status: data.status,
      medianSlideCount: data.medianSlideCount,
      medianDwellSeconds: data.medianDwellSeconds,
      p75DwellSeconds: data.p75DwellSeconds,
      closeRatePct: data.closeRatePct,
      benchmarkMetricsJson: structuredClone(data.benchmarkMetricsJson),
      cohortDigestHex: data.cohortDigestHex,
      idempotencyKey: data.idempotencyKey,
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.cohorts.set(record.id, record);
    return structuredClone(record);
  }

  async findCohortById(
    teamId: string,
    id: string,
    options?: { includeDeleted?: boolean },
  ): Promise<PortfolioBenchmarkCohortRecord | null> {
    const record = this.cohorts.get(id);
    if (!record || record.teamId !== teamId) return null;
    if (!options?.includeDeleted && record.deletedAt !== null) return null;
    return structuredClone(record);
  }

  async findCohortByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PortfolioBenchmarkCohortRecord | null> {
    for (const record of this.cohorts.values()) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey
      ) {
        return structuredClone(record);
      }
    }
    return null;
  }

  async listCohorts(
    filter: ListCohortsFilter,
  ): Promise<PortfolioBenchmarkCohortRecord[]> {
    const result: PortfolioBenchmarkCohortRecord[] = [];
    for (const record of this.cohorts.values()) {
      if (record.teamId !== filter.teamId) continue;
      if (!filter.includeDeleted && record.deletedAt !== null) continue;
      if (filter.fundingStage && record.fundingStage !== filter.fundingStage) {
        continue;
      }
      if (filter.sector && record.sector !== filter.sector) continue;
      if (filter.status && record.status !== filter.status) continue;
      result.push(structuredClone(record));
    }
    return result.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async updateCohort(
    teamId: string,
    id: string,
    expectedVersion: number,
    patch: UpdateCohortPatch,
  ): Promise<PortfolioBenchmarkCohortRecord | null> {
    const record = this.cohorts.get(id);
    if (!record || record.teamId !== teamId || record.deletedAt !== null) {
      return null;
    }
    if (record.version !== expectedVersion) {
      return null;
    }
    const updated: PortfolioBenchmarkCohortRecord = {
      ...record,
      cohortName: patch.cohortName ?? record.cohortName,
      fundingStage: patch.fundingStage ?? record.fundingStage,
      sector: patch.sector ?? record.sector,
      sampleSizeK: patch.sampleSizeK ?? record.sampleSizeK,
      status: patch.status ?? record.status,
      medianSlideCount: patch.medianSlideCount ?? record.medianSlideCount,
      medianDwellSeconds: patch.medianDwellSeconds ?? record.medianDwellSeconds,
      p75DwellSeconds: patch.p75DwellSeconds ?? record.p75DwellSeconds,
      closeRatePct: patch.closeRatePct ?? record.closeRatePct,
      benchmarkMetricsJson: patch.benchmarkMetricsJson
        ? structuredClone(patch.benchmarkMetricsJson)
        : record.benchmarkMetricsJson,
      cohortDigestHex: patch.cohortDigestHex ?? record.cohortDigestHex,
      version: record.version + 1,
      updatedAt: new Date(),
    };
    this.cohorts.set(id, updated);
    return structuredClone(updated);
  }

  async deleteCohortCascade(teamId: string, id: string): Promise<boolean> {
    const record = this.cohorts.get(id);
    if (!record || record.teamId !== teamId) {
      return false;
    }
    this.cohorts.delete(id);
    for (const [eventId, event] of this.usageEvents.entries()) {
      if (event.teamId === teamId && event.cohortId === id) {
        this.usageEvents.delete(eventId);
      }
    }
    return true;
  }

  async recordUsageEvent(
    data: CreateUsageEventData,
  ): Promise<PortfolioBenchmarkUsageEventRecord> {
    for (const event of this.usageEvents.values()) {
      if (
        event.teamId === data.teamId &&
        event.idempotencyKey === data.idempotencyKey
      ) {
        return structuredClone(event);
      }
    }
    const record: PortfolioBenchmarkUsageEventRecord = {
      id: `pbue_${randomUUID()}`,
      teamId: data.teamId,
      cohortId: data.cohortId,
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

  async listUsageEvents(
    teamId: string,
    cohortId?: string,
  ): Promise<PortfolioBenchmarkUsageEventRecord[]> {
    const result: PortfolioBenchmarkUsageEventRecord[] = [];
    for (const event of this.usageEvents.values()) {
      if (event.teamId !== teamId) continue;
      if (cohortId && event.cohortId !== cohortId) continue;
      result.push(structuredClone(event));
    }
    return result.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }
}
