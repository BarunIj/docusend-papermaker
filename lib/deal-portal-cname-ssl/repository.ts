import type { DealPortalCnameSslRecord } from "./types";

export interface CreateDealPortalSslRepoInput {
  teamId: string;
  idempotencyKey: string;
  hostname: string;
  cnameTarget: string;
  tlsVersion: string;
  hstsEnabled: boolean;
  verifyLatencySec: number;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateDealPortalSslRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: string;
  verifyLatencySec?: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface DealPortalCnameSslRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealPortalCnameSslRecord | null>;
  findById(
    teamId: string,
    id: string,
  ): Promise<DealPortalCnameSslRecord | null>;
  list(params: {
    teamId: string;
    hostname?: string;
    limit: number;
  }): Promise<DealPortalCnameSslRecord[]>;
  create(
    input: CreateDealPortalSslRepoInput,
  ): Promise<DealPortalCnameSslRecord>;
  updateOptimistic(
    input: UpdateDealPortalSslRepoInput,
  ): Promise<DealPortalCnameSslRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

export interface DealPortalCnameSslPrismaClient {
  dealPortalCnameSsl: {
    findUnique(args: {
      where: {
        teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
      };
    }): Promise<DealPortalCnameSslRecord | null>;
    findFirst(args: {
      where: { teamId: string; id: string };
    }): Promise<DealPortalCnameSslRecord | null>;
    findMany(args: {
      where: Record<string, unknown>;
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<DealPortalCnameSslRecord[]>;
    create(args: {
      data: CreateDealPortalSslRepoInput & { version: number };
    }): Promise<DealPortalCnameSslRecord>;
    updateMany(args: {
      where: { id: string; teamId: string; version: number };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: { id: string; teamId: string };
    }): Promise<{ count: number }>;
  };
}

export class PrismaDealPortalCnameSslRepository implements DealPortalCnameSslRepository {
  private readonly clientProvider: () => Promise<DealPortalCnameSslPrismaClient>;

  constructor(clientProvider?: () => Promise<DealPortalCnameSslPrismaClient>) {
    this.clientProvider =
      clientProvider ??
      (async () => {
        const mod = await import("@/lib/prisma");
        return mod.default as unknown as DealPortalCnameSslPrismaClient;
      });
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealPortalCnameSslRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.dealPortalCnameSsl.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<DealPortalCnameSslRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.dealPortalCnameSsl.findFirst({
      where: { teamId, id },
    });
  }

  async list(params: {
    teamId: string;
    hostname?: string;
    limit: number;
  }): Promise<DealPortalCnameSslRecord[]> {
    const prisma = await this.clientProvider();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.hostname) {
      where.hostname = params.hostname;
    }
    return prisma.dealPortalCnameSsl.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
  }

  async create(
    input: CreateDealPortalSslRepoInput,
  ): Promise<DealPortalCnameSslRecord> {
    const prisma = await this.clientProvider();
    return prisma.dealPortalCnameSsl.create({
      data: { ...input, version: 1 },
    });
  }

  async updateOptimistic(
    input: UpdateDealPortalSslRepoInput,
  ): Promise<DealPortalCnameSslRecord | null> {
    const prisma = await this.clientProvider();
    const data: Record<string, unknown> = {
      status: input.status,
      auditChecksum: input.auditChecksum,
      payloadJson: input.payloadJson,
      version: { increment: 1 },
    };
    if (typeof input.verifyLatencySec === "number") {
      data.verifyLatencySec = input.verifyLatencySec;
    }
    const res = await prisma.dealPortalCnameSsl.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data,
    });
    if (res.count === 0) {
      return null;
    }
    return prisma.dealPortalCnameSsl.findFirst({
      where: { id: input.id, teamId: input.teamId },
    });
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.clientProvider();
    const res = await prisma.dealPortalCnameSsl.deleteMany({
      where: { id, teamId },
    });
    return res.count > 0;
  }
}
