import type { VdrAiQaCitationRecord, VdrAiQaQueryRecord } from "./types";

export interface CreateVdrAiQaRepoInput {
  teamId: string;
  dataroomId: string;
  idempotencyKey: string;
  question: string;
  answerText: string;
  citationCount: number;
  degradedMode: boolean;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  citations: Array<{
    documentId: string;
    pageNumber: number;
    snippet: string;
    rrfScore: number;
  }>;
}

export interface UpdateVdrAiQaRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface VdrAiQaRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrAiQaQueryRecord | null>;
  findById(teamId: string, id: string): Promise<VdrAiQaQueryRecord | null>;
  list(params: {
    teamId: string;
    dataroomId?: string;
    limit: number;
  }): Promise<VdrAiQaQueryRecord[]>;
  createWithCitations(
    input: CreateVdrAiQaRepoInput,
  ): Promise<VdrAiQaQueryRecord>;
  updateOptimistic(
    input: UpdateVdrAiQaRepoInput,
  ): Promise<VdrAiQaQueryRecord | null>;
  deleteCascade(teamId: string, id: string): Promise<boolean>;
}

export interface VdrAiQaPrismaClient {
  vdrAiQaQuery: {
    findUnique(args: {
      where: {
        teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
      };
      include?: { citations?: boolean };
    }): Promise<VdrAiQaQueryRecord | null>;
    findFirst(args: {
      where: Record<string, unknown>;
      include?: { citations?: boolean };
    }): Promise<VdrAiQaQueryRecord | null>;
    findMany(args: {
      where: Record<string, unknown>;
      include?: { citations?: boolean };
      orderBy: Record<string, "asc" | "desc">;
      take: number;
    }): Promise<VdrAiQaQueryRecord[]>;
    create(args: {
      data: Record<string, unknown>;
      include?: { citations?: boolean };
    }): Promise<VdrAiQaQueryRecord>;
    updateMany(args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: Record<string, unknown>;
    }): Promise<{ count: number }>;
  };
  vdrAiQaCitation: {
    deleteMany(args: {
      where: Record<string, unknown>;
    }): Promise<{ count: number }>;
  };
}

export class PrismaVdrAiQaRepository implements VdrAiQaRepository {
  private prisma: VdrAiQaPrismaClient | null;

  constructor(prismaClient?: VdrAiQaPrismaClient) {
    this.prisma = prismaClient ?? null;
  }

  private async getPrisma(): Promise<VdrAiQaPrismaClient> {
    if (!this.prisma) {
      const mod = await import("@/lib/prisma");
      this.prisma = (mod.default ?? mod) as unknown as VdrAiQaPrismaClient;
    }
    return this.prisma;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrAiQaQueryRecord | null> {
    const prisma = await this.getPrisma();
    return prisma.vdrAiQaQuery.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
      include: { citations: true },
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<VdrAiQaQueryRecord | null> {
    const prisma = await this.getPrisma();
    return prisma.vdrAiQaQuery.findFirst({
      where: { id, teamId },
      include: { citations: true },
    });
  }

  async list(params: {
    teamId: string;
    dataroomId?: string;
    limit: number;
  }): Promise<VdrAiQaQueryRecord[]> {
    const prisma = await this.getPrisma();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.dataroomId) {
      where.dataroomId = params.dataroomId;
    }
    return prisma.vdrAiQaQuery.findMany({
      where,
      include: { citations: true },
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
  }

  async createWithCitations(
    input: CreateVdrAiQaRepoInput,
  ): Promise<VdrAiQaQueryRecord> {
    const prisma = await this.getPrisma();
    return prisma.vdrAiQaQuery.create({
      data: {
        teamId: input.teamId,
        dataroomId: input.dataroomId,
        idempotencyKey: input.idempotencyKey,
        question: input.question,
        answerText: input.answerText,
        citationCount: input.citationCount,
        degradedMode: input.degradedMode,
        status: input.status,
        version: 1,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
        citations: {
          create: input.citations.map((c) => ({
            teamId: input.teamId,
            documentId: c.documentId,
            pageNumber: c.pageNumber,
            snippet: c.snippet,
            rrfScore: c.rrfScore,
          })),
        },
      },
      include: { citations: true },
    });
  }

  async updateOptimistic(
    input: UpdateVdrAiQaRepoInput,
  ): Promise<VdrAiQaQueryRecord | null> {
    const prisma = await this.getPrisma();
    const res = await prisma.vdrAiQaQuery.updateMany({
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

  async deleteCascade(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getPrisma();
    await prisma.vdrAiQaCitation.deleteMany({
      where: { teamId, queryId: id },
    });
    const res = await prisma.vdrAiQaQuery.deleteMany({
      where: { id, teamId },
    });
    return res.count > 0;
  }
}

export type { VdrAiQaCitationRecord };
