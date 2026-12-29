import type { ApiKeyGrantRecord } from "./types";

export interface CreateApiKeyGrantRepoInput {
  teamId: string;
  idempotencyKey: string;
  keyPrefix: string;
  keyHash: string;
  sdkLanguage: string;
  contractVersion: string;
  scopesJson: string[];
  expiresAt: Date | null;
  status: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateApiKeyGrantRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: string;
  scopesJson?: string[];
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface ApiSdkRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ApiKeyGrantRecord | null>;
  findById(teamId: string, id: string): Promise<ApiKeyGrantRecord | null>;
  list(params: {
    teamId: string;
    status?: string;
    limit: number;
  }): Promise<ApiKeyGrantRecord[]>;
  create(input: CreateApiKeyGrantRepoInput): Promise<ApiKeyGrantRecord>;
  updateOptimistic(
    input: UpdateApiKeyGrantRepoInput,
  ): Promise<ApiKeyGrantRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

export interface ApiSdkPrismaClient {
  apiKeyGrant: {
    findUnique(args: {
      where: {
        teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
      };
    }): Promise<ApiKeyGrantRecord | null>;
    findFirst(args: {
      where: Record<string, unknown>;
    }): Promise<ApiKeyGrantRecord | null>;
    findMany(args: {
      where: Record<string, unknown>;
      orderBy: { createdAt: "desc" };
      take: number;
    }): Promise<ApiKeyGrantRecord[]>;
    create(args: {
      data: CreateApiKeyGrantRepoInput & { version: number };
    }): Promise<ApiKeyGrantRecord>;
    updateMany(args: {
      where: { id: string; teamId: string; version: number };
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: { id: string; teamId: string };
    }): Promise<{ count: number }>;
  };
}

export class PrismaApiSdkRepository implements ApiSdkRepository {
  private readonly clientProvider: () => Promise<ApiSdkPrismaClient>;

  constructor(clientProvider?: () => Promise<ApiSdkPrismaClient>) {
    this.clientProvider =
      clientProvider ??
      (async () => {
        const mod = await import("@/lib/prisma");
        return mod.default as unknown as ApiSdkPrismaClient;
      });
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ApiKeyGrantRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.apiKeyGrant.findUnique({
      where: { teamId_idempotencyKey: { teamId, idempotencyKey } },
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<ApiKeyGrantRecord | null> {
    const prisma = await this.clientProvider();
    return prisma.apiKeyGrant.findFirst({ where: { teamId, id } });
  }

  async list(params: {
    teamId: string;
    status?: string;
    limit: number;
  }): Promise<ApiKeyGrantRecord[]> {
    const prisma = await this.clientProvider();
    const where: Record<string, unknown> = { teamId: params.teamId };
    if (params.status) {
      where.status = params.status;
    }
    return prisma.apiKeyGrant.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: params.limit,
    });
  }

  async create(input: CreateApiKeyGrantRepoInput): Promise<ApiKeyGrantRecord> {
    const prisma = await this.clientProvider();
    return prisma.apiKeyGrant.create({
      data: { ...input, version: 1 },
    });
  }

  async updateOptimistic(
    input: UpdateApiKeyGrantRepoInput,
  ): Promise<ApiKeyGrantRecord | null> {
    const prisma = await this.clientProvider();
    const data: Record<string, unknown> = {
      status: input.status,
      auditChecksum: input.auditChecksum,
      payloadJson: input.payloadJson,
      version: { increment: 1 },
    };
    if (input.scopesJson) {
      data.scopesJson = input.scopesJson;
    }
    const res = await prisma.apiKeyGrant.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data,
    });
    if (res.count === 0) {
      return null;
    }
    return prisma.apiKeyGrant.findFirst({
      where: { id: input.id, teamId: input.teamId },
    });
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.clientProvider();
    const res = await prisma.apiKeyGrant.deleteMany({ where: { id, teamId } });
    return res.count > 0;
  }
}
