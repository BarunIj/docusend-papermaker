import type { GhostBuyerAlertRecord } from "./types";

export interface CreateGhostBuyerAlertRepoInput {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  asnConfidence: number;
  alertLatencyMin: number;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateGhostBuyerAlertRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface GhostBuyerAlertRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<GhostBuyerAlertRecord | null>;
  findById(teamId: string, id: string): Promise<GhostBuyerAlertRecord | null>;
  list(params: {
    teamId: string;
    dataroomId?: string;
    limit: number;
  }): Promise<GhostBuyerAlertRecord[]>;
  create(input: CreateGhostBuyerAlertRepoInput): Promise<GhostBuyerAlertRecord>;
  updateOptimistic(
    input: UpdateGhostBuyerAlertRepoInput,
  ): Promise<GhostBuyerAlertRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

export interface GhostBuyerAlertPrismaClient {
  ghostBuyerAlert: {
    findUnique(args: {
      where: {
        teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
      };
    }): Promise<GhostBuyerAlertRecord | null>;
    findFirst(args: {
      where: { teamId: string; id: string };
    }): Promise<GhostBuyerAlertRecord | null>;
    findMany(args: {
      where: Record<string, unknown>;
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<GhostBuyerAlertRecord[]>;
    create(args: {
      data: CreateGhostBuyerAlertRepoInput & { version: number };
    }): Promise<GhostBuyerAlertRecord>;
    updateMany(args: {
      where: { id: string; teamId: string; version: number };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: { id: string; teamId: string };
    }): Promise<{ count: number }>;
  };
}

export class PrismaGhostBuyerAlertRepository implements GhostBuyerAlertRepository {
  private readonly clientProvider: () => Promise<GhostBuyerAlertPrismaClient>;

  constructor(clientProvider?: () => Promise<GhostBuyerAlertPrismaClient>) {
    this.clientProvider =
      clientProvider ??
      (async () => {
        const mod = await import("@/lib/prisma");
        return mod.default as unknown as GhostBuyerAlertPrismaClient;
      });
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<GhostBuyerAlertRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.ghostBuyerAlert.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<GhostBuyerAlertRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.ghostBuyerAlert.findFirst({
      where: { teamId, id },
    });
  }

  async list(params: {
    teamId: string;
    dataroomId?: string;
    limit: number;
  }): Promise<GhostBuyerAlertRecord[]> {
    const prisma = await this.clientProvider();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.dataroomId) {
      where.dataroomId = params.dataroomId;
    }
    return prisma.ghostBuyerAlert.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
  }

  async create(
    input: CreateGhostBuyerAlertRepoInput,
  ): Promise<GhostBuyerAlertRecord> {
    const prisma = await this.clientProvider();
    return prisma.ghostBuyerAlert.create({
      data: { ...input, version: 1 },
    });
  }

  async updateOptimistic(
    input: UpdateGhostBuyerAlertRepoInput,
  ): Promise<GhostBuyerAlertRecord | null> {
    const prisma = await this.clientProvider();
    const res = await prisma.ghostBuyerAlert.updateMany({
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
    return prisma.ghostBuyerAlert.findFirst({
      where: { id: input.id, teamId: input.teamId },
    });
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.clientProvider();
    const res = await prisma.ghostBuyerAlert.deleteMany({
      where: { id, teamId },
    });
    return res.count > 0;
  }
}
