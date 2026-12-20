import type {
  GranularRebacPayload,
  GranularRebacPolicyRecord,
  RebacPolicyStatus,
  RebacRelation,
  RebacResourceType,
} from "./types";

export interface ListGranularRebacFilter {
  teamId: string;
  id?: string;
  resourceType?: RebacResourceType;
  resourceId?: string;
  principalId?: string;
  status?: RebacPolicyStatus;
  limit?: number;
}

export interface CreatePolicyPersistenceInput {
  teamId: string;
  idempotencyKey: string;
  resourceType: RebacResourceType;
  resourceId: string;
  principalId: string;
  relation: RebacRelation;
  permissionMask: number;
  status: RebacPolicyStatus;
  version: number;
  auditChecksum: string;
  payloadJson: GranularRebacPayload;
  createdByUserId: string;
}

export interface UpdatePolicyPersistenceInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  relation: RebacRelation;
  permissionMask: number;
  status: RebacPolicyStatus;
  version: number;
  auditChecksum: string;
  payloadJson: GranularRebacPayload;
}

export interface GranularRebacRepository {
  findById(
    teamId: string,
    id: string,
  ): Promise<GranularRebacPolicyRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<GranularRebacPolicyRecord | null>;
  list(filter: ListGranularRebacFilter): Promise<GranularRebacPolicyRecord[]>;
  findForEvaluation(params: {
    teamId: string;
    principalId: string;
    resourceType: RebacResourceType;
    resourceId: string;
    parentFolderId?: string | null;
  }): Promise<GranularRebacPolicyRecord[]>;
  create(
    input: CreatePolicyPersistenceInput,
  ): Promise<GranularRebacPolicyRecord>;
  updateWithVersion(
    input: UpdatePolicyPersistenceInput,
  ): Promise<GranularRebacPolicyRecord | null>;
  delete(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<GranularRebacPolicyRecord | null>;
}

export interface RawGranularRebacRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  resourceType: string;
  resourceId: string;
  principalId: string;
  relation: string;
  permissionMask: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PrismaGranularRebacDelegate {
  findFirst(args: Record<string, unknown>): Promise<RawGranularRebacRow | null>;
  findUnique(
    args: Record<string, unknown>,
  ): Promise<RawGranularRebacRow | null>;
  findMany(args: Record<string, unknown>): Promise<RawGranularRebacRow[]>;
  create(args: Record<string, unknown>): Promise<RawGranularRebacRow>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  delete(args: Record<string, unknown>): Promise<RawGranularRebacRow>;
}

export interface PrismaGranularRebacClient {
  granularRebacPolicy: PrismaGranularRebacDelegate;
}

function toPolicyRecord(row: RawGranularRebacRow): GranularRebacPolicyRecord {
  const payload =
    row.payloadJson && typeof row.payloadJson === "object"
      ? (row.payloadJson as GranularRebacPayload)
      : {};
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    resourceType: row.resourceType as RebacResourceType,
    resourceId: row.resourceId,
    principalId: row.principalId,
    relation: row.relation as RebacRelation,
    permissionMask: row.permissionMask,
    status: row.status as RebacPolicyStatus,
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

export class PrismaGranularRebacRepository implements GranularRebacRepository {
  private clientPromise: Promise<PrismaGranularRebacClient> | null = null;

  constructor(private readonly injectedClient?: PrismaGranularRebacClient) {}

  private async getDelegate(): Promise<PrismaGranularRebacDelegate> {
    if (this.injectedClient) {
      return this.injectedClient.granularRebacPolicy;
    }
    if (!this.clientPromise) {
      this.clientPromise = import("@/lib/prisma").then(
        (mod) => mod.default as unknown as PrismaGranularRebacClient,
      );
    }
    const client = await this.clientPromise;
    return client.granularRebacPolicy;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<GranularRebacPolicyRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { teamId, id },
    });
    return row ? toPolicyRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<GranularRebacPolicyRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? toPolicyRecord(row) : null;
  }

  async list(
    filter: ListGranularRebacFilter,
  ): Promise<GranularRebacPolicyRecord[]> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = {
      teamId: filter.teamId,
    };
    if (filter.id !== undefined) where.id = filter.id;
    if (filter.resourceType !== undefined)
      where.resourceType = filter.resourceType;
    if (filter.resourceId !== undefined) where.resourceId = filter.resourceId;
    if (filter.principalId !== undefined)
      where.principalId = filter.principalId;
    if (filter.status !== undefined) where.status = filter.status;

    const rows = await delegate.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: filter.limit ?? 50,
    });
    return rows.map(toPolicyRecord);
  }

  async findForEvaluation(params: {
    teamId: string;
    principalId: string;
    resourceType: RebacResourceType;
    resourceId: string;
    parentFolderId?: string | null;
  }): Promise<GranularRebacPolicyRecord[]> {
    const delegate = await this.getDelegate();
    const orClauses: Record<string, unknown>[] = [
      {
        resourceType: params.resourceType,
        resourceId: params.resourceId,
      },
    ];
    if (params.resourceType === "FILE" && params.parentFolderId) {
      orClauses.push({
        resourceType: "FOLDER",
        resourceId: params.parentFolderId,
      });
    }
    const rows = await delegate.findMany({
      where: {
        teamId: params.teamId,
        principalId: params.principalId,
        status: "ACTIVE",
        OR: orClauses,
      },
      orderBy: [{ createdAt: "asc" }],
    });
    return rows.map(toPolicyRecord);
  }

  async create(
    input: CreatePolicyPersistenceInput,
  ): Promise<GranularRebacPolicyRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        principalId: input.principalId,
        relation: input.relation,
        permissionMask: input.permissionMask,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
      },
    });
    return toPolicyRecord(row);
  }

  async updateWithVersion(
    input: UpdatePolicyPersistenceInput,
  ): Promise<GranularRebacPolicyRecord | null> {
    const delegate = await this.getDelegate();
    const updated = await delegate.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        relation: input.relation,
        permissionMask: input.permissionMask,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
      },
    });
    if (updated.count === 0) {
      return null;
    }
    return this.findById(input.teamId, input.id);
  }

  async delete(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<GranularRebacPolicyRecord | null> {
    const existing = await this.findById(teamId, id);
    if (!existing) {
      return null;
    }
    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      return null;
    }
    const delegate = await this.getDelegate();
    const deleted = await delegate.delete({
      where: { id: existing.id },
    });
    return toPolicyRecord(deleted);
  }
}
