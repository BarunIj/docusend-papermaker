import type {
  MetricDriftPayload,
  MetricDriftScanRecord,
  MetricDriftStatus,
} from "./types";

export interface CreateMetricDriftScanData {
  teamId: string;
  idempotencyKey: string;
  metricName: string;
  sourceDocId: string;
  comparisonDocId: string;
  variancePct: number;
  status: MetricDriftStatus;
  version: number;
  auditChecksum: string;
  payloadJson: MetricDriftPayload;
  createdByUserId: string;
}

export interface UpdateMetricDriftScanParams {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: MetricDriftStatus;
  auditChecksum: string;
  payloadJson: MetricDriftPayload;
}

export interface ListMetricDriftScansFilters {
  metricName?: string;
  status?: MetricDriftStatus;
  limit?: number;
}

export interface MetricDriftScannerRepository {
  findById(teamId: string, id: string): Promise<MetricDriftScanRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<MetricDriftScanRecord | null>;
  listByTeam(
    teamId: string,
    filters?: ListMetricDriftScansFilters,
  ): Promise<MetricDriftScanRecord[]>;
  create(data: CreateMetricDriftScanData): Promise<MetricDriftScanRecord>;
  updateWithOptimisticLock(
    params: UpdateMetricDriftScanParams,
  ): Promise<MetricDriftScanRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

interface MetricDriftScanDelegate {
  findFirst(args: Record<string, unknown>): Promise<unknown>;
  findUnique(args: Record<string, unknown>): Promise<unknown>;
  findMany(args: Record<string, unknown>): Promise<unknown[]>;
  create(args: Record<string, unknown>): Promise<unknown>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
}

function toRecord(raw: unknown): MetricDriftScanRecord {
  const row = raw as Record<string, unknown>;
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    idempotencyKey: String(row.idempotencyKey),
    metricName: String(row.metricName),
    sourceDocId: String(row.sourceDocId),
    comparisonDocId: String(row.comparisonDocId),
    variancePct: Number(row.variancePct),
    status: row.status as MetricDriftStatus,
    version: Number(row.version),
    auditChecksum: String(row.auditChecksum),
    payloadJson: row.payloadJson as MetricDriftPayload,
    createdByUserId: String(row.createdByUserId),
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt
        : new Date(String(row.createdAt)),
    updatedAt:
      row.updatedAt instanceof Date
        ? row.updatedAt
        : new Date(String(row.updatedAt)),
  };
}

export class PrismaMetricDriftScannerRepository implements MetricDriftScannerRepository {
  private async getDelegate(): Promise<MetricDriftScanDelegate> {
    const { default: prisma } = await import("@/lib/prisma");
    return (prisma as unknown as { metricDriftScan: MetricDriftScanDelegate })
      .metricDriftScan;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<MetricDriftScanRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? toRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<MetricDriftScanRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? toRecord(row) : null;
  }

  async listByTeam(
    teamId: string,
    filters: ListMetricDriftScansFilters = {},
  ): Promise<MetricDriftScanRecord[]> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = { teamId };
    if (filters.metricName) {
      where.metricName = filters.metricName;
    }
    if (filters.status) {
      where.status = filters.status;
    }
    const rows = await delegate.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filters.limit ?? 50,
    });
    return rows.map(toRecord);
  }

  async create(
    data: CreateMetricDriftScanData,
  ): Promise<MetricDriftScanRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        metricName: data.metricName,
        sourceDocId: data.sourceDocId,
        comparisonDocId: data.comparisonDocId,
        variancePct: data.variancePct,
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
    params: UpdateMetricDriftScanParams,
  ): Promise<MetricDriftScanRecord | null> {
    const delegate = await this.getDelegate();
    const result = await delegate.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: {
        status: params.status,
        version: params.expectedVersion + 1,
        auditChecksum: params.auditChecksum,
        payloadJson: params.payloadJson,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(params.teamId, params.id);
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const delegate = await this.getDelegate();
    const result = await delegate.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
