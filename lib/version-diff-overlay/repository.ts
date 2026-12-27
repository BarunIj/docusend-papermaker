import type { VersionDiffOverlayRecord } from "./types";

export interface CreateVersionDiffRepoInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  fromVersion: number;
  toVersion: number;
  renderLatencyMs: number;
  deltasJson: unknown;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateVersionDiffRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface VersionDiffOverlayRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VersionDiffOverlayRecord | null>;
  findById(
    teamId: string,
    id: string,
  ): Promise<VersionDiffOverlayRecord | null>;
  list(params: {
    teamId: string;
    documentId?: string;
    limit: number;
  }): Promise<VersionDiffOverlayRecord[]>;
  create(input: CreateVersionDiffRepoInput): Promise<VersionDiffOverlayRecord>;
  updateOptimistic(
    input: UpdateVersionDiffRepoInput,
  ): Promise<VersionDiffOverlayRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

export interface VersionDiffOverlayPrismaClient {
  versionDiffOverlay: {
    findUnique(args: {
      where: {
        teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
      };
    }): Promise<VersionDiffOverlayRecord | null>;
    findFirst(args: {
      where: { teamId: string; id: string };
    }): Promise<VersionDiffOverlayRecord | null>;
    findMany(args: {
      where: Record<string, unknown>;
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<VersionDiffOverlayRecord[]>;
    create(args: {
      data: CreateVersionDiffRepoInput & { version: number };
    }): Promise<VersionDiffOverlayRecord>;
    updateMany(args: {
      where: { id: string; teamId: string; version: number };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: { id: string; teamId: string };
    }): Promise<{ count: number }>;
  };
}

export class PrismaVersionDiffOverlayRepository implements VersionDiffOverlayRepository {
  private readonly clientProvider: () => Promise<VersionDiffOverlayPrismaClient>;

  constructor(clientProvider?: () => Promise<VersionDiffOverlayPrismaClient>) {
    this.clientProvider =
      clientProvider ??
      (async () => {
        const mod = await import("@/lib/prisma");
        return mod.default as unknown as VersionDiffOverlayPrismaClient;
      });
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VersionDiffOverlayRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.versionDiffOverlay.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<VersionDiffOverlayRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.versionDiffOverlay.findFirst({
      where: { teamId, id },
    });
  }

  async list(params: {
    teamId: string;
    documentId?: string;
    limit: number;
  }): Promise<VersionDiffOverlayRecord[]> {
    const prisma = await this.clientProvider();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.documentId) {
      where.documentId = params.documentId;
    }
    return prisma.versionDiffOverlay.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
  }

  async create(
    input: CreateVersionDiffRepoInput,
  ): Promise<VersionDiffOverlayRecord> {
    const prisma = await this.clientProvider();
    return prisma.versionDiffOverlay.create({
      data: { ...input, version: 1 },
    });
  }

  async updateOptimistic(
    input: UpdateVersionDiffRepoInput,
  ): Promise<VersionDiffOverlayRecord | null> {
    const prisma = await this.clientProvider();
    const res = await prisma.versionDiffOverlay.updateMany({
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
    return prisma.versionDiffOverlay.findFirst({
      where: { id: input.id, teamId: input.teamId },
    });
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.clientProvider();
    const res = await prisma.versionDiffOverlay.deleteMany({
      where: { id, teamId },
    });
    return res.count > 0;
  }
}
