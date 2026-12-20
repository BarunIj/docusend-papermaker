import type { PlatformIntegrationBindingRecord } from "./types";

export interface CreatePlatformBindingRepoInput {
  teamId: string;
  idempotencyKey: string;
  platformId: string;
  bindingStatus: string;
  zedToken: string | null;
  hopOverheadMs: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdatePlatformBindingRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  bindingStatus: string;
  zedToken: string | null;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface PlatformIntegrationRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PlatformIntegrationBindingRecord | null>;
  findById(
    teamId: string,
    id: string,
  ): Promise<PlatformIntegrationBindingRecord | null>;
  list(params: {
    teamId: string;
    platformId?: string;
    limit: number;
  }): Promise<PlatformIntegrationBindingRecord[]>;
  create(
    input: CreatePlatformBindingRepoInput,
  ): Promise<PlatformIntegrationBindingRecord>;
  updateOptimistic(
    input: UpdatePlatformBindingRepoInput,
  ): Promise<PlatformIntegrationBindingRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

export interface PlatformIntegrationPrismaClient {
  platformIntegrationBinding: {
    findUnique(args: {
      where: {
        teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
      };
    }): Promise<PlatformIntegrationBindingRecord | null>;
    findFirst(args: {
      where: { teamId: string; id: string };
    }): Promise<PlatformIntegrationBindingRecord | null>;
    findMany(args: {
      where: Record<string, unknown>;
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<PlatformIntegrationBindingRecord[]>;
    create(args: {
      data: CreatePlatformBindingRepoInput & { version: number };
    }): Promise<PlatformIntegrationBindingRecord>;
    updateMany(args: {
      where: { id: string; teamId: string; version: number };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: { id: string; teamId: string };
    }): Promise<{ count: number }>;
  };
}

export class PrismaPlatformIntegrationRepository implements PlatformIntegrationRepository {
  private readonly clientProvider: () => Promise<PlatformIntegrationPrismaClient>;

  constructor(clientProvider?: () => Promise<PlatformIntegrationPrismaClient>) {
    this.clientProvider =
      clientProvider ??
      (async () => {
        const mod = await import("@/lib/prisma");
        return mod.default as unknown as PlatformIntegrationPrismaClient;
      });
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PlatformIntegrationBindingRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.platformIntegrationBinding.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<PlatformIntegrationBindingRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.platformIntegrationBinding.findFirst({
      where: { teamId, id },
    });
  }

  async list(params: {
    teamId: string;
    platformId?: string;
    limit: number;
  }): Promise<PlatformIntegrationBindingRecord[]> {
    const prisma = await this.clientProvider();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.platformId) {
      where.platformId = params.platformId;
    }
    return prisma.platformIntegrationBinding.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
  }

  async create(
    input: CreatePlatformBindingRepoInput,
  ): Promise<PlatformIntegrationBindingRecord> {
    const prisma = await this.clientProvider();
    return prisma.platformIntegrationBinding.create({
      data: { ...input, version: 1 },
    });
  }

  async updateOptimistic(
    input: UpdatePlatformBindingRepoInput,
  ): Promise<PlatformIntegrationBindingRecord | null> {
    const prisma = await this.clientProvider();
    const res = await prisma.platformIntegrationBinding.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        bindingStatus: input.bindingStatus,
        zedToken: input.zedToken,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) {
      return null;
    }
    return prisma.platformIntegrationBinding.findFirst({
      where: { id: input.id, teamId: input.teamId },
    });
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.clientProvider();
    const res = await prisma.platformIntegrationBinding.deleteMany({
      where: { id, teamId },
    });
    return res.count > 0;
  }
}
