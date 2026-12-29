import type { EnterpriseScimSyncRecord } from "./types";

export interface CreateEnterpriseScimRepoInput {
  teamId: string;
  idempotencyKey: string;
  idpProtocol: string;
  externalGroupId: string;
  mappedRole: string;
  tupleCount: number;
  propagationMs: number;
  prevAuditHash: string;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateEnterpriseScimRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: string;
  mappedRole: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface EnterpriseScimRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<EnterpriseScimSyncRecord | null>;
  findById(
    teamId: string,
    id: string,
  ): Promise<EnterpriseScimSyncRecord | null>;
  findLatest(teamId: string): Promise<EnterpriseScimSyncRecord | null>;
  list(params: {
    teamId: string;
    externalGroupId?: string;
    limit: number;
  }): Promise<EnterpriseScimSyncRecord[]>;
  create(
    input: CreateEnterpriseScimRepoInput,
  ): Promise<EnterpriseScimSyncRecord>;
  updateOptimistic(
    input: UpdateEnterpriseScimRepoInput,
  ): Promise<EnterpriseScimSyncRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

export interface EnterpriseScimPrismaClient {
  enterpriseScimSync: {
    findUnique(args: {
      where: {
        teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
      };
    }): Promise<EnterpriseScimSyncRecord | null>;
    findFirst(args: {
      where: Record<string, unknown>;
      orderBy?: { createdAt: "desc" };
    }): Promise<EnterpriseScimSyncRecord | null>;
    findMany(args: {
      where: Record<string, unknown>;
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<EnterpriseScimSyncRecord[]>;
    create(args: {
      data: CreateEnterpriseScimRepoInput & { version: number };
    }): Promise<EnterpriseScimSyncRecord>;
    updateMany(args: {
      where: { id: string; teamId: string; version: number };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: { id: string; teamId: string };
    }): Promise<{ count: number }>;
  };
}

export class PrismaEnterpriseScimRepository implements EnterpriseScimRepository {
  private readonly clientProvider: () => Promise<EnterpriseScimPrismaClient>;

  constructor(clientProvider?: () => Promise<EnterpriseScimPrismaClient>) {
    this.clientProvider =
      clientProvider ??
      (async () => {
        const mod = await import("@/lib/prisma");
        return mod.default as unknown as EnterpriseScimPrismaClient;
      });
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<EnterpriseScimSyncRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.enterpriseScimSync.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<EnterpriseScimSyncRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.enterpriseScimSync.findFirst({ where: { teamId, id } });
  }

  async findLatest(teamId: string): Promise<EnterpriseScimSyncRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.enterpriseScimSync.findFirst({
      where: { teamId },
      orderBy: { createdAt: "desc" },
    });
  }

  async list(params: {
    teamId: string;
    externalGroupId?: string;
    limit: number;
  }): Promise<EnterpriseScimSyncRecord[]> {
    const prisma = await this.clientProvider();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.externalGroupId) {
      where.externalGroupId = params.externalGroupId;
    }
    return prisma.enterpriseScimSync.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
  }

  async create(
    input: CreateEnterpriseScimRepoInput,
  ): Promise<EnterpriseScimSyncRecord> {
    const prisma = await this.clientProvider();
    return prisma.enterpriseScimSync.create({ data: { ...input, version: 1 } });
  }

  async updateOptimistic(
    input: UpdateEnterpriseScimRepoInput,
  ): Promise<EnterpriseScimSyncRecord | null> {
    const prisma = await this.clientProvider();
    const res = await prisma.enterpriseScimSync.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        status: input.status,
        mappedRole: input.mappedRole,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) {
      return null;
    }
    return prisma.enterpriseScimSync.findFirst({
      where: { id: input.id, teamId: input.teamId },
    });
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.clientProvider();
    const res = await prisma.enterpriseScimSync.deleteMany({
      where: { id, teamId },
    });
    return res.count > 0;
  }
}
