import type { TelemetrySloWindowRecord } from "./types";

export interface CreateTelemetrySloRepoInput {
  teamId: string;
  idempotencyKey: string;
  serviceName: string;
  windowMinutes: number;
  totalTraces: number;
  sampledTraces: number;
  errorTraces: number;
  highLatencyCnt: number;
  p95LatencyMs: number;
  sloTargetPct: number;
  errorBudgetPct: number;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateTelemetrySloRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface TelemetrySloRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<TelemetrySloWindowRecord | null>;
  findById(
    teamId: string,
    id: string,
  ): Promise<TelemetrySloWindowRecord | null>;
  list(params: {
    teamId: string;
    serviceName?: string;
    limit: number;
  }): Promise<TelemetrySloWindowRecord[]>;
  create(input: CreateTelemetrySloRepoInput): Promise<TelemetrySloWindowRecord>;
  updateOptimistic(
    input: UpdateTelemetrySloRepoInput,
  ): Promise<TelemetrySloWindowRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

export interface TelemetrySloPrismaClient {
  telemetrySloWindow: {
    findUnique(args: {
      where: {
        teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
      };
    }): Promise<TelemetrySloWindowRecord | null>;
    findFirst(args: {
      where: Record<string, unknown>;
    }): Promise<TelemetrySloWindowRecord | null>;
    findMany(args: {
      where: Record<string, unknown>;
      orderBy: Record<string, "asc" | "desc">;
      take: number;
    }): Promise<TelemetrySloWindowRecord[]>;
    create(args: {
      data: Record<string, unknown>;
    }): Promise<TelemetrySloWindowRecord>;
    updateMany(args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: Record<string, unknown>;
    }): Promise<{ count: number }>;
  };
}

export class PrismaTelemetrySloRepository implements TelemetrySloRepository {
  private prisma: TelemetrySloPrismaClient | null;

  constructor(prismaClient?: TelemetrySloPrismaClient) {
    this.prisma = prismaClient ?? null;
  }

  private async getPrisma(): Promise<TelemetrySloPrismaClient> {
    if (!this.prisma) {
      const mod = await import("@/lib/prisma");
      this.prisma = (mod.default ?? mod) as unknown as TelemetrySloPrismaClient;
    }
    return this.prisma;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<TelemetrySloWindowRecord | null> {
    const prisma = await this.getPrisma();
    return prisma.telemetrySloWindow.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<TelemetrySloWindowRecord | null> {
    const prisma = await this.getPrisma();
    return prisma.telemetrySloWindow.findFirst({ where: { id, teamId } });
  }

  async list(params: {
    teamId: string;
    serviceName?: string;
    limit: number;
  }): Promise<TelemetrySloWindowRecord[]> {
    const prisma = await this.getPrisma();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.serviceName) where.serviceName = params.serviceName;
    return prisma.telemetrySloWindow.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
  }

  async create(
    input: CreateTelemetrySloRepoInput,
  ): Promise<TelemetrySloWindowRecord> {
    const prisma = await this.getPrisma();
    return prisma.telemetrySloWindow.create({
      data: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        serviceName: input.serviceName,
        windowMinutes: input.windowMinutes,
        totalTraces: input.totalTraces,
        sampledTraces: input.sampledTraces,
        errorTraces: input.errorTraces,
        highLatencyCnt: input.highLatencyCnt,
        p95LatencyMs: input.p95LatencyMs,
        sloTargetPct: input.sloTargetPct,
        errorBudgetPct: input.errorBudgetPct,
        status: input.status,
        version: 1,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
      },
    });
  }

  async updateOptimistic(
    input: UpdateTelemetrySloRepoInput,
  ): Promise<TelemetrySloWindowRecord | null> {
    const prisma = await this.getPrisma();
    const res = await prisma.telemetrySloWindow.updateMany({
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
    if (res.count === 0) return null;
    return this.findById(input.teamId, input.id);
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getPrisma();
    const res = await prisma.telemetrySloWindow.deleteMany({
      where: { id, teamId },
    });
    return res.count > 0;
  }
}
