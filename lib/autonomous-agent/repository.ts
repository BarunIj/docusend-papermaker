import type { AutonomousAgentRunRecord } from "./types";

export interface CreateAutonomousAgentRepoInput {
  teamId: string;
  idempotencyKey: string;
  goalSummary: string;
  maxSteps: number;
  stepsExecuted: number;
  spinUpMs: number;
  planGraphJson: Record<string, unknown>;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateAutonomousAgentRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: string;
  stepsExecuted: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface AutonomousAgentRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AutonomousAgentRunRecord | null>;
  findById(
    teamId: string,
    id: string,
  ): Promise<AutonomousAgentRunRecord | null>;
  list(params: {
    teamId: string;
    status?: string;
    limit: number;
  }): Promise<AutonomousAgentRunRecord[]>;
  create(
    input: CreateAutonomousAgentRepoInput,
  ): Promise<AutonomousAgentRunRecord>;
  updateOptimistic(
    input: UpdateAutonomousAgentRepoInput,
  ): Promise<AutonomousAgentRunRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

export interface AutonomousAgentPrismaClient {
  autonomousAgentRun: {
    findUnique(args: {
      where: {
        teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
      };
    }): Promise<AutonomousAgentRunRecord | null>;
    findFirst(args: {
      where: { teamId: string; id: string };
    }): Promise<AutonomousAgentRunRecord | null>;
    findMany(args: {
      where: Record<string, unknown>;
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<AutonomousAgentRunRecord[]>;
    create(args: {
      data: CreateAutonomousAgentRepoInput & { version: number };
    }): Promise<AutonomousAgentRunRecord>;
    updateMany(args: {
      where: { id: string; teamId: string; version: number };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: { id: string; teamId: string };
    }): Promise<{ count: number }>;
  };
}

export class PrismaAutonomousAgentRepository implements AutonomousAgentRepository {
  private readonly clientProvider: () => Promise<AutonomousAgentPrismaClient>;

  constructor(clientProvider?: () => Promise<AutonomousAgentPrismaClient>) {
    this.clientProvider =
      clientProvider ??
      (async () => {
        const mod = await import("@/lib/prisma");
        return mod.default as unknown as AutonomousAgentPrismaClient;
      });
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AutonomousAgentRunRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.autonomousAgentRun.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<AutonomousAgentRunRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.autonomousAgentRun.findFirst({ where: { teamId, id } });
  }

  async list(params: {
    teamId: string;
    status?: string;
    limit: number;
  }): Promise<AutonomousAgentRunRecord[]> {
    const prisma = await this.clientProvider();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.status) {
      where.status = params.status;
    }
    return prisma.autonomousAgentRun.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
  }

  async create(
    input: CreateAutonomousAgentRepoInput,
  ): Promise<AutonomousAgentRunRecord> {
    const prisma = await this.clientProvider();
    return prisma.autonomousAgentRun.create({ data: { ...input, version: 1 } });
  }

  async updateOptimistic(
    input: UpdateAutonomousAgentRepoInput,
  ): Promise<AutonomousAgentRunRecord | null> {
    const prisma = await this.clientProvider();
    const res = await prisma.autonomousAgentRun.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        status: input.status,
        stepsExecuted: input.stepsExecuted,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) {
      return null;
    }
    return prisma.autonomousAgentRun.findFirst({
      where: { id: input.id, teamId: input.teamId },
    });
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.clientProvider();
    const res = await prisma.autonomousAgentRun.deleteMany({
      where: { id, teamId },
    });
    return res.count > 0;
  }
}
