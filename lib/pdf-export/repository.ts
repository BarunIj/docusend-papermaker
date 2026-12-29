import { randomUUID } from "node:crypto";
import type { DocumentExportJobRecord, PdfExportStatus } from "./types";

export interface CreateExportJobPersistenceInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  templateKey: string;
  format: string;
  artifactSha256: string;
  renderMs: number;
  status: PdfExportStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateExportJobPersistenceInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: PdfExportStatus;
  renderMs?: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface ListExportJobsPersistenceInput {
  teamId: string;
  documentId?: string;
  status?: PdfExportStatus;
  limit: number;
}

export interface PdfExportRepository {
  findById(teamId: string, id: string): Promise<DocumentExportJobRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DocumentExportJobRecord | null>;
  listByTeam(
    params: ListExportJobsPersistenceInput,
  ): Promise<DocumentExportJobRecord[]>;
  create(
    data: CreateExportJobPersistenceInput,
  ): Promise<DocumentExportJobRecord>;
  updateWithOptimisticLock(
    params: UpdateExportJobPersistenceInput,
  ): Promise<DocumentExportJobRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

interface RawDocumentExportJobRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  templateKey: string;
  format: string;
  artifactSha256: string;
  renderMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PrismaDocumentExportJobDelegate {
  findFirst(args: {
    where: Record<string, unknown>;
  }): Promise<RawDocumentExportJobRow | null>;
  findUnique(args: {
    where: {
      teamId_idempotencyKey: {
        teamId: string;
        idempotencyKey: string;
      };
    };
  }): Promise<RawDocumentExportJobRow | null>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy: { createdAt: "desc" | "asc" };
    take: number;
  }): Promise<RawDocumentExportJobRow[]>;
  create(args: {
    data: Record<string, unknown>;
  }): Promise<RawDocumentExportJobRow>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface PrismaClientLike {
  documentExportJob: PrismaDocumentExportJobDelegate;
}

function toRecord(row: RawDocumentExportJobRow): DocumentExportJobRecord {
  const payload =
    row.payloadJson &&
    typeof row.payloadJson === "object" &&
    !Array.isArray(row.payloadJson)
      ? (row.payloadJson as Record<string, unknown>)
      : {};
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    documentId: row.documentId,
    templateKey: row.templateKey,
    format: row.format,
    artifactSha256: row.artifactSha256,
    renderMs: row.renderMs,
    status: row.status as PdfExportStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
    updatedAt:
      row.updatedAt instanceof Date ? row.updatedAt : new Date(row.updatedAt),
  };
}

export class PrismaPdfExportRepository implements PdfExportRepository {
  private readonly injectedPrisma?: PrismaClientLike;

  constructor(prismaClient?: PrismaClientLike) {
    this.injectedPrisma = prismaClient;
  }

  private async getDelegate(): Promise<PrismaDocumentExportJobDelegate> {
    if (this.injectedPrisma) {
      return this.injectedPrisma.documentExportJob;
    }
    const { default: prisma } = await import("@/lib/prisma");
    return (prisma as unknown as PrismaClientLike).documentExportJob;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<DocumentExportJobRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? toRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DocumentExportJobRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? toRecord(row) : null;
  }

  async listByTeam(
    params: ListExportJobsPersistenceInput,
  ): Promise<DocumentExportJobRecord[]> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = {
      teamId: params.teamId,
    };
    if (params.documentId) {
      where.documentId = params.documentId;
    }
    if (params.status) {
      where.status = params.status;
    }
    const rows = await delegate.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
    return rows.map(toRecord);
  }

  async create(
    data: CreateExportJobPersistenceInput,
  ): Promise<DocumentExportJobRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        documentId: data.documentId,
        templateKey: data.templateKey,
        format: data.format,
        artifactSha256: data.artifactSha256,
        renderMs: data.renderMs,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return toRecord(row);
  }

  async updateWithOptimisticLock(
    params: UpdateExportJobPersistenceInput,
  ): Promise<DocumentExportJobRecord | null> {
    const delegate = await this.getDelegate();
    const updateData: Record<string, unknown> = {
      status: params.status,
      auditChecksum: params.auditChecksum,
      payloadJson: params.payloadJson,
      version: { increment: 1 },
    };
    if (params.renderMs !== undefined) {
      updateData.renderMs = params.renderMs;
    }

    const result = await delegate.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: updateData,
    });

    if (result.count === 0) {
      return null;
    }

    const updated = await delegate.findFirst({
      where: {
        id: params.id,
        teamId: params.teamId,
      },
    });
    return updated ? toRecord(updated) : null;
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const delegate = await this.getDelegate();
    const result = await delegate.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}

export class InMemoryPdfExportRepository implements PdfExportRepository {
  private readonly records = new Map<string, DocumentExportJobRecord>();

  async findById(
    teamId: string,
    id: string,
  ): Promise<DocumentExportJobRecord | null> {
    const record = this.records.get(id);
    if (!record || record.teamId !== teamId) return null;
    return { ...record, payloadJson: { ...record.payloadJson } };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DocumentExportJobRecord | null> {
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
    params: ListExportJobsPersistenceInput,
  ): Promise<DocumentExportJobRecord[]> {
    const items = Array.from(this.records.values())
      .filter((record) => {
        if (record.teamId !== params.teamId) return false;
        if (params.documentId && record.documentId !== params.documentId) {
          return false;
        }
        if (params.status && record.status !== params.status) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, params.limit);

    return items.map((record) => ({
      ...record,
      payloadJson: { ...record.payloadJson },
    }));
  }

  async create(
    data: CreateExportJobPersistenceInput,
  ): Promise<DocumentExportJobRecord> {
    const existing = await this.findByIdempotencyKey(
      data.teamId,
      data.idempotencyKey,
    );
    if (existing) {
      const error = new Error(
        "Unique constraint failed on uq_f24_team_idempotency",
      ) as Error & {
        code?: string;
      };
      error.code = "P2002";
      throw error;
    }

    const now = new Date();
    const record: DocumentExportJobRecord = {
      id: `exp_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      documentId: data.documentId,
      templateKey: data.templateKey,
      format: data.format,
      artifactSha256: data.artifactSha256,
      renderMs: data.renderMs,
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
    params: UpdateExportJobPersistenceInput,
  ): Promise<DocumentExportJobRecord | null> {
    const existing = this.records.get(params.id);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: DocumentExportJobRecord = {
      ...existing,
      status: params.status,
      renderMs: params.renderMs ?? existing.renderMs,
      auditChecksum: params.auditChecksum,
      payloadJson: { ...params.payloadJson },
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.records.set(updated.id, updated);
    return { ...updated, payloadJson: { ...updated.payloadJson } };
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const existing = this.records.get(id);
    if (!existing || existing.teamId !== teamId) {
      return false;
    }
    this.records.delete(id);
    return true;
  }
}
