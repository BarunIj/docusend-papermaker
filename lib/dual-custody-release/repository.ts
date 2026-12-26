import type { Prisma } from "@prisma/client";

import type {
  DualCustodyApprovalEntry,
  DualCustodyReleaseRecord,
  DualCustodyReleaseStatus,
} from "./types";

export interface RepositoryCreateParams {
  teamId: string;
  idempotencyKey: string;
  folderId: string;
  requiredQuorum: number;
  approvalsJson: DualCustodyApprovalEntry[];
  status: DualCustodyReleaseStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface RepositoryUpdateParams {
  id: string;
  teamId: string;
  expectedVersion: number;
  approvalsJson: DualCustodyApprovalEntry[];
  status: DualCustodyReleaseStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface RepositoryListParams {
  teamId: string;
  folderId?: string;
  status?: DualCustodyReleaseStatus;
  limit: number;
}

export interface DualCustodyReleaseRepository {
  findById(
    id: string,
    teamId: string,
  ): Promise<DualCustodyReleaseRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DualCustodyReleaseRecord | null>;
  list(params: RepositoryListParams): Promise<DualCustodyReleaseRecord[]>;
  create(params: RepositoryCreateParams): Promise<DualCustodyReleaseRecord>;
  updateWithVersion(
    params: RepositoryUpdateParams,
  ): Promise<DualCustodyReleaseRecord | null>;
  delete(id: string, teamId: string): Promise<boolean>;
}

function toRecord(row: Record<string, unknown>): DualCustodyReleaseRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    idempotencyKey: String(row.idempotencyKey),
    folderId: String(row.folderId),
    requiredQuorum: Number(row.requiredQuorum),
    approvalsJson: Array.isArray(row.approvalsJson)
      ? (row.approvalsJson as DualCustodyApprovalEntry[])
      : [],
    status: String(row.status) as DualCustodyReleaseStatus,
    version: Number(row.version),
    auditChecksum: String(row.auditChecksum),
    payloadJson:
      row.payloadJson && typeof row.payloadJson === "object"
        ? (row.payloadJson as Record<string, unknown>)
        : {},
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

export class PrismaDualCustodyReleaseRepository implements DualCustodyReleaseRepository {
  private async getClient() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma.dualCustodyRelease;
  }

  async findById(
    id: string,
    teamId: string,
  ): Promise<DualCustodyReleaseRecord | null> {
    const model = await this.getClient();
    const row = await model.findFirst({ where: { id, teamId } });
    return row ? toRecord(row as unknown as Record<string, unknown>) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DualCustodyReleaseRecord | null> {
    const model = await this.getClient();
    const row = await model.findFirst({
      where: { teamId, idempotencyKey },
    });
    return row ? toRecord(row as unknown as Record<string, unknown>) : null;
  }

  async list(
    params: RepositoryListParams,
  ): Promise<DualCustodyReleaseRecord[]> {
    const model = await this.getClient();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.folderId) {
      where.folderId = params.folderId;
    }
    if (params.status) {
      where.status = params.status;
    }
    const rows = await model.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
    return (rows as unknown as Array<Record<string, unknown>>).map(toRecord);
  }

  async create(
    params: RepositoryCreateParams,
  ): Promise<DualCustodyReleaseRecord> {
    const model = await this.getClient();
    const row = await model.create({
      data: {
        teamId: params.teamId,
        idempotencyKey: params.idempotencyKey,
        folderId: params.folderId,
        requiredQuorum: params.requiredQuorum,
        approvalsJson: params.approvalsJson.map((entry) => ({ ...entry })),
        status: params.status,
        version: params.version,
        auditChecksum: params.auditChecksum,
        payloadJson: params.payloadJson as Prisma.InputJsonObject,
        createdByUserId: params.createdByUserId,
      },
    });
    return toRecord(row as unknown as Record<string, unknown>);
  }

  async updateWithVersion(
    params: RepositoryUpdateParams,
  ): Promise<DualCustodyReleaseRecord | null> {
    const model = await this.getClient();
    const result = await model.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: {
        approvalsJson: params.approvalsJson.map((entry) => ({ ...entry })),
        status: params.status,
        version: params.version,
        auditChecksum: params.auditChecksum,
        payloadJson: params.payloadJson as Prisma.InputJsonObject,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(params.id, params.teamId);
  }

  async delete(id: string, teamId: string): Promise<boolean> {
    const model = await this.getClient();
    const result = await model.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
