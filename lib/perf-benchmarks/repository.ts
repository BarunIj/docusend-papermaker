import type { PerfBenchmarkRunRecord } from "./types";

export interface CreatePerfBenchmarkRepoInput {
  teamId: string;
  idempotencyKey: string;
  routeKey: string;
  cacheStrategy: string;
  baselineP95Ms: number;
  optimizedP95Ms: number;
  reductionPct: number;
  cacheHitRatio: number;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdatePerfBenchmarkRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: string;
  optimizedP95Ms: number;
  reductionPct: number;
  cacheHitRatio: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface PerfBenchmarksRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PerfBenchmarkRunRecord | null>;
  findById(teamId: string, id: string): Promise<PerfBenchmarkRunRecord | null>;
  list(params: {
    teamId: string;
    routeKey?: string;
    limit: number;
  }): Promise<PerfBenchmarkRunRecord[]>;
  create(input: CreatePerfBenchmarkRepoInput): Promise<PerfBenchmarkRunRecord>;
  updateOptimistic(
    input: UpdatePerfBenchmarkRepoInput,
  ): Promise<PerfBenchmarkRunRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

export interface PerfBenchmarksPrismaClient {
  perfBenchmarkRun: {
    findUnique(args: {
      where: {
        teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
      };
    }): Promise<PerfBenchmarkRunRecord | null>;
    findFirst(args: {
      where: Record<string, unknown>;
    }): Promise<PerfBenchmarkRunRecord | null>;
    findMany(args: {
      where: Record<string, unknown>;
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<PerfBenchmarkRunRecord[]>;
    create(args: {
      data: CreatePerfBenchmarkRepoInput & { version: number };
    }): Promise<PerfBenchmarkRunRecord>;
    updateMany(args: {
      where: { id: string; teamId: string; version: number };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: { id: string; teamId: string };
    }): Promise<{ count: number }>;
  };
}

export class PrismaPerfBenchmarksRepository implements PerfBenchmarksRepository {
  private readonly clientProvider: () => Promise<PerfBenchmarksPrismaClient>;

  constructor(clientProvider?: () => Promise<PerfBenchmarksPrismaClient>) {
    this.clientProvider =
      clientProvider ??
      (async () => {
        const mod = await import("@/lib/prisma");
        return mod.default as unknown as PerfBenchmarksPrismaClient;
      });
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PerfBenchmarkRunRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.perfBenchmarkRun.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<PerfBenchmarkRunRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.perfBenchmarkRun.findFirst({ where: { teamId, id } });
  }

  async list(params: {
    teamId: string;
    routeKey?: string;
    limit: number;
  }): Promise<PerfBenchmarkRunRecord[]> {
    const prisma = await this.clientProvider();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.routeKey) {
      where.routeKey = params.routeKey;
    }
    return prisma.perfBenchmarkRun.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
  }

  async create(
    input: CreatePerfBenchmarkRepoInput,
  ): Promise<PerfBenchmarkRunRecord> {
    const prisma = await this.clientProvider();
    return prisma.perfBenchmarkRun.create({ data: { ...input, version: 1 } });
  }

  async updateOptimistic(
    input: UpdatePerfBenchmarkRepoInput,
  ): Promise<PerfBenchmarkRunRecord | null> {
    const prisma = await this.clientProvider();
    const res = await prisma.perfBenchmarkRun.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        status: input.status,
        optimizedP95Ms: input.optimizedP95Ms,
        reductionPct: input.reductionPct,
        cacheHitRatio: input.cacheHitRatio,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) {
      return null;
    }
    return prisma.perfBenchmarkRun.findFirst({
      where: { id: input.id, teamId: input.teamId },
    });
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.clientProvider();
    const res = await prisma.perfBenchmarkRun.deleteMany({
      where: { id, teamId },
    });
    return res.count > 0;
  }
}
