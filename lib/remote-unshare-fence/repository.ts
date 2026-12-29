import type { RemoteUnshareFenceRecord } from "./types";

export interface CreateRemoteUnshareRepoInput {
  teamId: string;
  idempotencyKey: string;
  linkId: string;
  blockedAsnsJson: unknown;
  allowlistCidrsJson: unknown;
  revokeLatencyMs: number;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateRemoteUnshareRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface RemoteUnshareFenceRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<RemoteUnshareFenceRecord | null>;
  findById(
    teamId: string,
    id: string,
  ): Promise<RemoteUnshareFenceRecord | null>;
  list(params: {
    teamId: string;
    linkId?: string;
    limit: number;
  }): Promise<RemoteUnshareFenceRecord[]>;
  create(
    input: CreateRemoteUnshareRepoInput,
  ): Promise<RemoteUnshareFenceRecord>;
  updateOptimistic(
    input: UpdateRemoteUnshareRepoInput,
  ): Promise<RemoteUnshareFenceRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

export interface RemoteUnshareFencePrismaClient {
  remoteUnshareFence: {
    findUnique(args: {
      where: {
        teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
      };
    }): Promise<RemoteUnshareFenceRecord | null>;
    findFirst(args: {
      where: { teamId: string; id: string };
    }): Promise<RemoteUnshareFenceRecord | null>;
    findMany(args: {
      where: Record<string, unknown>;
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<RemoteUnshareFenceRecord[]>;
    create(args: {
      data: CreateRemoteUnshareRepoInput & { version: number };
    }): Promise<RemoteUnshareFenceRecord>;
    updateMany(args: {
      where: { id: string; teamId: string; version: number };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: { id: string; teamId: string };
    }): Promise<{ count: number }>;
  };
}

export class PrismaRemoteUnshareFenceRepository implements RemoteUnshareFenceRepository {
  private readonly clientProvider: () => Promise<RemoteUnshareFencePrismaClient>;

  constructor(clientProvider?: () => Promise<RemoteUnshareFencePrismaClient>) {
    this.clientProvider =
      clientProvider ??
      (async () => {
        const mod = await import("@/lib/prisma");
        return mod.default as unknown as RemoteUnshareFencePrismaClient;
      });
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<RemoteUnshareFenceRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.remoteUnshareFence.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<RemoteUnshareFenceRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.remoteUnshareFence.findFirst({
      where: { teamId, id },
    });
  }

  async list(params: {
    teamId: string;
    linkId?: string;
    limit: number;
  }): Promise<RemoteUnshareFenceRecord[]> {
    const prisma = await this.clientProvider();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.linkId) {
      where.linkId = params.linkId;
    }
    return prisma.remoteUnshareFence.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
  }

  async create(
    input: CreateRemoteUnshareRepoInput,
  ): Promise<RemoteUnshareFenceRecord> {
    const prisma = await this.clientProvider();
    return prisma.remoteUnshareFence.create({
      data: { ...input, version: 1 },
    });
  }

  async updateOptimistic(
    input: UpdateRemoteUnshareRepoInput,
  ): Promise<RemoteUnshareFenceRecord | null> {
    const prisma = await this.clientProvider();
    const res = await prisma.remoteUnshareFence.updateMany({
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
    return prisma.remoteUnshareFence.findFirst({
      where: { id: input.id, teamId: input.teamId },
    });
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.clientProvider();
    const res = await prisma.remoteUnshareFence.deleteMany({
      where: { id, teamId },
    });
    return res.count > 0;
  }
}
