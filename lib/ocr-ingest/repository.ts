import { randomUUID } from "node:crypto";
import type {
  ListOcrJobsFilter,
  OcrEngineTier,
  OcrExtractionJobRecord,
  OcrExtractionPayload,
  OcrJobStatus,
} from "./types";

export interface CreateOcrJobRecordData {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  engineTier: OcrEngineTier;
  pageCount: number;
  confidenceScore: number;
  msPerPage: number;
  status: OcrJobStatus;
  version: number;
  auditChecksum: string;
  payloadJson: OcrExtractionPayload;
  createdByUserId: string;
}

export interface UpdateOcrJobRecordData {
  teamId: string;
  id: string;
  expectedVersion: number;
  nextVersion: number;
  status: OcrJobStatus;
  engineTier: OcrEngineTier;
  confidenceScore: number;
  msPerPage: number;
  auditChecksum: string;
  payloadJson: OcrExtractionPayload;
}

export interface OcrIngestRepository {
  findById(teamId: string, id: string): Promise<OcrExtractionJobRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<OcrExtractionJobRecord | null>;
  listByTeam(filter: ListOcrJobsFilter): Promise<OcrExtractionJobRecord[]>;
  create(data: CreateOcrJobRecordData): Promise<OcrExtractionJobRecord>;
  updateWithOptimisticLock(
    data: UpdateOcrJobRecordData,
  ): Promise<OcrExtractionJobRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

interface PrismaOcrExtractionJobRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  engineTier: string;
  pageCount: number;
  confidenceScore: number;
  msPerPage: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PrismaOcrExtractionJobDelegate {
  findFirst(args: {
    where: Record<string, unknown>;
  }): Promise<PrismaOcrExtractionJobRow | null>;
  findUnique(args: {
    where: Record<string, unknown>;
  }): Promise<PrismaOcrExtractionJobRow | null>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, "asc" | "desc">;
    take?: number;
    skip?: number;
  }): Promise<PrismaOcrExtractionJobRow[]>;
  create(args: {
    data: Record<string, unknown>;
  }): Promise<PrismaOcrExtractionJobRow>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface PrismaClientWithOcrJob {
  ocrExtractionJob: PrismaOcrExtractionJobDelegate;
}

function mapRowToRecord(
  row: PrismaOcrExtractionJobRow,
): OcrExtractionJobRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    documentId: row.documentId,
    engineTier: row.engineTier as OcrEngineTier,
    pageCount: row.pageCount,
    confidenceScore: row.confidenceScore,
    msPerPage: row.msPerPage,
    status: row.status as OcrJobStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: (row.payloadJson ?? {}) as OcrExtractionPayload,
    createdByUserId: row.createdByUserId,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
    updatedAt:
      row.updatedAt instanceof Date ? row.updatedAt : new Date(row.updatedAt),
  };
}

export class PrismaOcrIngestRepository implements OcrIngestRepository {
  private readonly injectedPrisma?: PrismaClientWithOcrJob;

  constructor(prismaClient?: PrismaClientWithOcrJob) {
    this.injectedPrisma = prismaClient;
  }

  private async getDelegate(): Promise<PrismaOcrExtractionJobDelegate> {
    if (this.injectedPrisma) {
      return this.injectedPrisma.ocrExtractionJob;
    }
    const { default: prisma } = await import("@/lib/prisma");
    return (prisma as unknown as PrismaClientWithOcrJob).ocrExtractionJob;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<OcrExtractionJobRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<OcrExtractionJobRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async listByTeam(
    filter: ListOcrJobsFilter,
  ): Promise<OcrExtractionJobRecord[]> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = { teamId: filter.teamId };
    if (filter.documentId) where.documentId = filter.documentId;
    if (filter.status) where.status = filter.status;
    if (filter.engineTier) where.engineTier = filter.engineTier;

    const rows = await delegate.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filter.limit ?? 25,
      skip: filter.offset ?? 0,
    });
    return rows.map(mapRowToRecord);
  }

  async create(data: CreateOcrJobRecordData): Promise<OcrExtractionJobRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        documentId: data.documentId,
        engineTier: data.engineTier,
        pageCount: data.pageCount,
        confidenceScore: data.confidenceScore,
        msPerPage: data.msPerPage,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRowToRecord(row);
  }

  async updateWithOptimisticLock(
    data: UpdateOcrJobRecordData,
  ): Promise<OcrExtractionJobRecord | null> {
    const delegate = await this.getDelegate();
    const updated = await delegate.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: {
        status: data.status,
        engineTier: data.engineTier,
        confidenceScore: data.confidenceScore,
        msPerPage: data.msPerPage,
        version: data.nextVersion,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
      },
    });
    if (updated.count === 0) {
      return null;
    }
    return this.findById(data.teamId, data.id);
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const delegate = await this.getDelegate();
    const result = await delegate.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}

export class InMemoryOcrIngestRepository implements OcrIngestRepository {
  private readonly records = new Map<string, OcrExtractionJobRecord>();

  async findById(
    teamId: string,
    id: string,
  ): Promise<OcrExtractionJobRecord | null> {
    const found = this.records.get(id);
    if (!found || found.teamId !== teamId) return null;
    return { ...found, payloadJson: { ...found.payloadJson } };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<OcrExtractionJobRecord | null> {
    for (const record of this.records.values()) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey
      ) {
        return { ...record, payloadJson: { ...record.payloadJson } };
      }
    }
    return null;
  }

  async listByTeam(
    filter: ListOcrJobsFilter,
  ): Promise<OcrExtractionJobRecord[]> {
    const matched = Array.from(this.records.values())
      .filter((record) => {
        if (record.teamId !== filter.teamId) return false;
        if (filter.documentId && record.documentId !== filter.documentId) {
          return false;
        }
        if (filter.status && record.status !== filter.status) return false;
        if (filter.engineTier && record.engineTier !== filter.engineTier) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? 25;
    return matched
      .slice(offset, offset + limit)
      .map((r) => ({ ...r, payloadJson: { ...r.payloadJson } }));
  }

  async create(data: CreateOcrJobRecordData): Promise<OcrExtractionJobRecord> {
    const existing = await this.findByIdempotencyKey(
      data.teamId,
      data.idempotencyKey,
    );
    if (existing) {
      throw new Error(
        `Unique constraint failed on uq_f30_team_idempotency (${data.teamId}, ${data.idempotencyKey})`,
      );
    }
    const now = new Date();
    const record: OcrExtractionJobRecord = {
      id: `ocr_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      documentId: data.documentId,
      engineTier: data.engineTier,
      pageCount: data.pageCount,
      confidenceScore: data.confidenceScore,
      msPerPage: data.msPerPage,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record, payloadJson: { ...record.payloadJson } };
  }

  async updateWithOptimisticLock(
    data: UpdateOcrJobRecordData,
  ): Promise<OcrExtractionJobRecord | null> {
    const existing = this.records.get(data.id);
    if (
      !existing ||
      existing.teamId !== data.teamId ||
      existing.version !== data.expectedVersion
    ) {
      return null;
    }
    const updated: OcrExtractionJobRecord = {
      ...existing,
      status: data.status,
      engineTier: data.engineTier,
      confidenceScore: data.confidenceScore,
      msPerPage: data.msPerPage,
      version: data.nextVersion,
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      updatedAt: new Date(),
    };
    this.records.set(updated.id, updated);
    return { ...updated, payloadJson: { ...updated.payloadJson } };
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const existing = this.records.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    return this.records.delete(id);
  }
}
