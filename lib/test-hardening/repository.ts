import {
  type HardeningRunStatus,
  type TestDagNode,
  type TestHardeningCheckpointRecord,
  type TestHardeningRunRecord,
} from "./types";

export interface TestHardeningRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<TestHardeningRunRecord | null>;
  createRun(
    record: Omit<TestHardeningRunRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<TestHardeningRunRecord>;
  getRun(teamId: string, runId: string): Promise<TestHardeningRunRecord | null>;
  listRuns(teamId: string): Promise<TestHardeningRunRecord[]>;
  updateRunWithVersion(params: {
    teamId: string;
    runId: string;
    expectedVersion: number;
    status: HardeningRunStatus;
    passedCount: number;
    failedCount: number;
    skippedCount: number;
    auditChecksum: string;
  }): Promise<TestHardeningRunRecord | null>;
  createCheckpoint(
    record: Omit<TestHardeningCheckpointRecord, "id" | "createdAt">,
  ): Promise<TestHardeningCheckpointRecord>;
  listCheckpoints(
    teamId: string,
    runId: string,
  ): Promise<TestHardeningCheckpointRecord[]>;
  deleteRunCascade(teamId: string, runId: string): Promise<boolean>;
}

export class PrismaTestHardeningRepository implements TestHardeningRepository {
  private async db() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma as unknown as {
      testHardeningRun: {
        findUnique: (args: unknown) => Promise<TestHardeningRunRecord | null>;
        findFirst: (args: unknown) => Promise<TestHardeningRunRecord | null>;
        findMany: (args: unknown) => Promise<TestHardeningRunRecord[]>;
        create: (args: unknown) => Promise<TestHardeningRunRecord>;
        updateMany: (args: unknown) => Promise<{ count: number }>;
        deleteMany: (args: unknown) => Promise<{ count: number }>;
      };
      testHardeningCheckpoint: {
        create: (args: unknown) => Promise<TestHardeningCheckpointRecord>;
        findMany: (args: unknown) => Promise<TestHardeningCheckpointRecord[]>;
        deleteMany: (args: unknown) => Promise<{ count: number }>;
      };
    };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<TestHardeningRunRecord | null> {
    const prisma = await this.db();
    return prisma.testHardeningRun.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async createRun(
    record: Omit<TestHardeningRunRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<TestHardeningRunRecord> {
    const prisma = await this.db();
    return prisma.testHardeningRun.create({
      data: {
        teamId: record.teamId,
        idempotencyKey: record.idempotencyKey,
        suiteName: record.suiteName,
        status: record.status,
        dagGraphJson: record.dagGraphJson as unknown as TestDagNode[],
        payloadJson: record.payloadJson,
        passedCount: record.passedCount,
        failedCount: record.failedCount,
        skippedCount: record.skippedCount,
        version: record.version,
        auditChecksum: record.auditChecksum,
        createdByUserId: record.createdByUserId,
      },
    });
  }

  async getRun(
    teamId: string,
    runId: string,
  ): Promise<TestHardeningRunRecord | null> {
    const prisma = await this.db();
    return prisma.testHardeningRun.findFirst({
      where: { id: runId, teamId },
    });
  }

  async listRuns(teamId: string): Promise<TestHardeningRunRecord[]> {
    const prisma = await this.db();
    return prisma.testHardeningRun.findMany({
      where: { teamId },
      orderBy: { createdAt: "desc" },
    });
  }

  async updateRunWithVersion(params: {
    teamId: string;
    runId: string;
    expectedVersion: number;
    status: HardeningRunStatus;
    passedCount: number;
    failedCount: number;
    skippedCount: number;
    auditChecksum: string;
  }): Promise<TestHardeningRunRecord | null> {
    const prisma = await this.db();
    const updated = await prisma.testHardeningRun.updateMany({
      where: {
        id: params.runId,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: {
        status: params.status,
        passedCount: params.passedCount,
        failedCount: params.failedCount,
        skippedCount: params.skippedCount,
        auditChecksum: params.auditChecksum,
        version: { increment: 1 },
      },
    });
    if (updated.count === 0) {
      return null;
    }
    return this.getRun(params.teamId, params.runId);
  }

  async createCheckpoint(
    record: Omit<TestHardeningCheckpointRecord, "id" | "createdAt">,
  ): Promise<TestHardeningCheckpointRecord> {
    const prisma = await this.db();
    return prisma.testHardeningCheckpoint.create({ data: record });
  }

  async listCheckpoints(
    teamId: string,
    runId: string,
  ): Promise<TestHardeningCheckpointRecord[]> {
    const prisma = await this.db();
    return prisma.testHardeningCheckpoint.findMany({
      where: { teamId, runId },
      orderBy: { createdAt: "asc" },
    });
  }

  async deleteRunCascade(teamId: string, runId: string): Promise<boolean> {
    const prisma = await this.db();
    await prisma.testHardeningCheckpoint.deleteMany({
      where: { teamId, runId },
    });
    const res = await prisma.testHardeningRun.deleteMany({
      where: { id: runId, teamId },
    });
    return res.count > 0;
  }
}
