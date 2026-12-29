import type {
  WebauthnStepupPolicyRecord,
  WebauthnStepupPolicyStatus,
} from "./types";

export interface CreateRepositoryRecord {
  teamId: string;
  idempotencyKey: string;
  folderId: string;
  requireFido2: boolean;
  ssoDomain: string;
  verifyLatencyMs: number;
  status: WebauthnStepupPolicyStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateRepositoryRecord {
  folderId?: string;
  requireFido2?: boolean;
  ssoDomain?: string;
  verifyLatencyMs?: number;
  status?: WebauthnStepupPolicyStatus;
  version: number;
  auditChecksum: string;
  payloadJson?: Record<string, unknown>;
}

export interface ListRepositoryFilter {
  teamId: string;
  folderId?: string;
  status?: WebauthnStepupPolicyStatus;
}

export interface WebauthnStepupPolicyRepository {
  findById(
    id: string,
    teamId: string,
  ): Promise<WebauthnStepupPolicyRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<WebauthnStepupPolicyRecord | null>;
  listByTeam(
    filter: ListRepositoryFilter,
  ): Promise<WebauthnStepupPolicyRecord[]>;
  create(data: CreateRepositoryRecord): Promise<WebauthnStepupPolicyRecord>;
  updateWithVersion(
    id: string,
    teamId: string,
    expectedVersion: number,
    data: UpdateRepositoryRecord,
  ): Promise<WebauthnStepupPolicyRecord | null>;
  deleteById(id: string, teamId: string): Promise<boolean>;
}

type PrismaPolicyRow = {
  id: string;
  teamId: string;
  idempotencyKey: string;
  folderId: string;
  requireFido2: boolean;
  ssoDomain: string;
  verifyLatencyMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
};

function mapRow(row: PrismaPolicyRow): WebauthnStepupPolicyRecord {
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
    folderId: row.folderId,
    requireFido2: row.requireFido2,
    ssoDomain: row.ssoDomain,
    verifyLatencyMs: row.verifyLatencyMs,
    status: row.status as WebauthnStepupPolicyStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaWebauthnStepupPolicyRepository implements WebauthnStepupPolicyRepository {
  private async getClient() {
    const { default: prisma } = await import("@/lib/prisma");
    return (
      prisma as unknown as {
        webauthnStepupPolicy: {
          findFirst(args: unknown): Promise<PrismaPolicyRow | null>;
          findUnique(args: unknown): Promise<PrismaPolicyRow | null>;
          findMany(args: unknown): Promise<PrismaPolicyRow[]>;
          create(args: unknown): Promise<PrismaPolicyRow>;
          updateMany(args: unknown): Promise<{ count: number }>;
          deleteMany(args: unknown): Promise<{ count: number }>;
        };
      }
    ).webauthnStepupPolicy;
  }

  async findById(
    id: string,
    teamId: string,
  ): Promise<WebauthnStepupPolicyRecord | null> {
    const model = await this.getClient();
    const row = await model.findFirst({ where: { id, teamId } });
    return row ? mapRow(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<WebauthnStepupPolicyRecord | null> {
    const model = await this.getClient();
    const row = await model.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
    return row ? mapRow(row) : null;
  }

  async listByTeam(
    filter: ListRepositoryFilter,
  ): Promise<WebauthnStepupPolicyRecord[]> {
    const model = await this.getClient();
    const where: Record<string, unknown> = { teamId: filter.teamId };
    if (filter.folderId !== undefined) where.folderId = filter.folderId;
    if (filter.status !== undefined) where.status = filter.status;
    const rows = await model.findMany({
      where,
      orderBy: { updatedAt: "desc" },
    });
    return rows.map(mapRow);
  }

  async create(
    data: CreateRepositoryRecord,
  ): Promise<WebauthnStepupPolicyRecord> {
    const model = await this.getClient();
    const row = await model.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        folderId: data.folderId,
        requireFido2: data.requireFido2,
        ssoDomain: data.ssoDomain,
        verifyLatencyMs: data.verifyLatencyMs,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRow(row);
  }

  async updateWithVersion(
    id: string,
    teamId: string,
    expectedVersion: number,
    data: UpdateRepositoryRecord,
  ): Promise<WebauthnStepupPolicyRecord | null> {
    const model = await this.getClient();
    const updateData: Record<string, unknown> = {
      version: data.version,
      auditChecksum: data.auditChecksum,
    };
    if (data.folderId !== undefined) updateData.folderId = data.folderId;
    if (data.requireFido2 !== undefined)
      updateData.requireFido2 = data.requireFido2;
    if (data.ssoDomain !== undefined) updateData.ssoDomain = data.ssoDomain;
    if (data.verifyLatencyMs !== undefined)
      updateData.verifyLatencyMs = data.verifyLatencyMs;
    if (data.status !== undefined) updateData.status = data.status;
    if (data.payloadJson !== undefined)
      updateData.payloadJson = data.payloadJson;

    const result = await model.updateMany({
      where: { id, teamId, version: expectedVersion },
      data: updateData,
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(id, teamId);
  }

  async deleteById(id: string, teamId: string): Promise<boolean> {
    const model = await this.getClient();
    const result = await model.deleteMany({ where: { id, teamId } });
    return result.count > 0;
  }
}
