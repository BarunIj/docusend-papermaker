import {
  type AnalyticsSessionStatus,
  type InvestorAnalyticsSessionRecord,
  type InvestorPageDwellEventRecord,
} from "./types";

export interface InvestorAnalyticsRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<InvestorAnalyticsSessionRecord | null>;
  createSession(
    record: Omit<
      InvestorAnalyticsSessionRecord,
      "id" | "createdAt" | "updatedAt"
    >,
  ): Promise<InvestorAnalyticsSessionRecord>;
  getSession(
    teamId: string,
    sessionId: string,
  ): Promise<InvestorAnalyticsSessionRecord | null>;
  listSessions(
    teamId: string,
    documentId?: string,
  ): Promise<InvestorAnalyticsSessionRecord[]>;
  updateSessionWithVersion(params: {
    teamId: string;
    sessionId: string;
    expectedVersion: number;
    totalDwellMs: number;
    completionRate: number;
    status: AnalyticsSessionStatus;
    auditChecksum: string;
  }): Promise<InvestorAnalyticsSessionRecord | null>;
  appendPageEvent(
    record: Omit<InvestorPageDwellEventRecord, "id" | "recordedAt">,
  ): Promise<InvestorPageDwellEventRecord>;
  listPageEvents(
    teamId: string,
    sessionId: string,
  ): Promise<InvestorPageDwellEventRecord[]>;
  deleteSessionCascade(teamId: string, sessionId: string): Promise<boolean>;
}

export class PrismaInvestorAnalyticsRepository implements InvestorAnalyticsRepository {
  private async db() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma as unknown as {
      investorAnalyticsSession: {
        findUnique: (
          args: unknown,
        ) => Promise<InvestorAnalyticsSessionRecord | null>;
        findFirst: (
          args: unknown,
        ) => Promise<InvestorAnalyticsSessionRecord | null>;
        findMany: (args: unknown) => Promise<InvestorAnalyticsSessionRecord[]>;
        create: (args: unknown) => Promise<InvestorAnalyticsSessionRecord>;
        updateMany: (args: unknown) => Promise<{ count: number }>;
        deleteMany: (args: unknown) => Promise<{ count: number }>;
      };
      investorPageDwellEvent: {
        create: (args: unknown) => Promise<InvestorPageDwellEventRecord>;
        findMany: (args: unknown) => Promise<InvestorPageDwellEventRecord[]>;
        deleteMany: (args: unknown) => Promise<{ count: number }>;
      };
    };
  }

  async findByIdempotencyKey(teamId: string, idempotencyKey: string) {
    const prisma = await this.db();
    return prisma.investorAnalyticsSession.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async createSession(
    record: Omit<
      InvestorAnalyticsSessionRecord,
      "id" | "createdAt" | "updatedAt"
    >,
  ) {
    const prisma = await this.db();
    return prisma.investorAnalyticsSession.create({ data: record });
  }

  async getSession(teamId: string, sessionId: string) {
    const prisma = await this.db();
    return prisma.investorAnalyticsSession.findFirst({
      where: { id: sessionId, teamId },
    });
  }

  async listSessions(teamId: string, documentId?: string) {
    const prisma = await this.db();
    return prisma.investorAnalyticsSession.findMany({
      where: documentId ? { teamId, documentId } : { teamId },
      orderBy: { createdAt: "desc" },
    });
  }

  async updateSessionWithVersion(params: {
    teamId: string;
    sessionId: string;
    expectedVersion: number;
    totalDwellMs: number;
    completionRate: number;
    status: AnalyticsSessionStatus;
    auditChecksum: string;
  }) {
    const prisma = await this.db();
    const res = await prisma.investorAnalyticsSession.updateMany({
      where: {
        id: params.sessionId,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: {
        totalDwellMs: params.totalDwellMs,
        completionRate: params.completionRate,
        status: params.status,
        auditChecksum: params.auditChecksum,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) return null;
    return this.getSession(params.teamId, params.sessionId);
  }

  async appendPageEvent(
    record: Omit<InvestorPageDwellEventRecord, "id" | "recordedAt">,
  ) {
    const prisma = await this.db();
    return prisma.investorPageDwellEvent.create({ data: record });
  }

  async listPageEvents(teamId: string, sessionId: string) {
    const prisma = await this.db();
    return prisma.investorPageDwellEvent.findMany({
      where: { teamId, sessionId },
      orderBy: { recordedAt: "asc" },
    });
  }

  async deleteSessionCascade(teamId: string, sessionId: string) {
    const prisma = await this.db();
    await prisma.investorPageDwellEvent.deleteMany({
      where: { teamId, sessionId },
    });
    const res = await prisma.investorAnalyticsSession.deleteMany({
      where: { id: sessionId, teamId },
    });
    return res.count > 0;
  }
}
