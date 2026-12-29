import type { CanaryHoneypotTrapRecord } from "./types";

export interface CreateCanaryHoneypotRepoInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  buyerId: string;
  fingerprintHash: string;
  microVariantJson: unknown;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateCanaryHoneypotRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface CanaryHoneypotTrapRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CanaryHoneypotTrapRecord | null>;
  findById(
    teamId: string,
    id: string,
  ): Promise<CanaryHoneypotTrapRecord | null>;
  list(params: {
    teamId: string;
    documentId?: string;
    limit: number;
  }): Promise<CanaryHoneypotTrapRecord[]>;
  create(
    input: CreateCanaryHoneypotRepoInput,
  ): Promise<CanaryHoneypotTrapRecord>;
  updateOptimistic(
    input: UpdateCanaryHoneypotRepoInput,
  ): Promise<CanaryHoneypotTrapRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

export interface CanaryHoneypotTrapPrismaClient {
  canaryHoneypotTrap: {
    findUnique(args: {
      where: {
        teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
      };
    }): Promise<CanaryHoneypotTrapRecord | null>;
    findFirst(args: {
      where: { teamId: string; id: string };
    }): Promise<CanaryHoneypotTrapRecord | null>;
    findMany(args: {
      where: Record<string, unknown>;
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<CanaryHoneypotTrapRecord[]>;
    create(args: {
      data: CreateCanaryHoneypotRepoInput & { version: number };
    }): Promise<CanaryHoneypotTrapRecord>;
    updateMany(args: {
      where: { id: string; teamId: string; version: number };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: { id: string; teamId: string };
    }): Promise<{ count: number }>;
  };
}

export class PrismaCanaryHoneypotTrapRepository implements CanaryHoneypotTrapRepository {
  private readonly clientProvider: () => Promise<CanaryHoneypotTrapPrismaClient>;

  constructor(clientProvider?: () => Promise<CanaryHoneypotTrapPrismaClient>) {
    this.clientProvider =
      clientProvider ??
      (async () => {
        const mod = await import("@/lib/prisma");
        return mod.default as unknown as CanaryHoneypotTrapPrismaClient;
      });
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CanaryHoneypotTrapRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.canaryHoneypotTrap.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<CanaryHoneypotTrapRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.canaryHoneypotTrap.findFirst({
      where: { teamId, id },
    });
  }

  async list(params: {
    teamId: string;
    documentId?: string;
    limit: number;
  }): Promise<CanaryHoneypotTrapRecord[]> {
    const prisma = await this.clientProvider();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.documentId) {
      where.documentId = params.documentId;
    }
    return prisma.canaryHoneypotTrap.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
  }

  async create(
    input: CreateCanaryHoneypotRepoInput,
  ): Promise<CanaryHoneypotTrapRecord> {
    const prisma = await this.clientProvider();
    return prisma.canaryHoneypotTrap.create({
      data: { ...input, version: 1 },
    });
  }

  async updateOptimistic(
    input: UpdateCanaryHoneypotRepoInput,
  ): Promise<CanaryHoneypotTrapRecord | null> {
    const prisma = await this.clientProvider();
    const res = await prisma.canaryHoneypotTrap.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        status: input.status,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) {
      return null;
    }
    return prisma.canaryHoneypotTrap.findFirst({
      where: { id: input.id, teamId: input.teamId },
    });
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.clientProvider();
    const res = await prisma.canaryHoneypotTrap.deleteMany({
      where: { id, teamId },
    });
    return res.count > 0;
  }
}
