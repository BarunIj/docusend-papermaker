import type {
  CrmConnectionRecord,
  CrmConnectionStatus,
  CrmDeliveryAttemptRecord,
  CrmDeliveryStatus,
  CrmEventType,
  CrmProvider,
  CrmWebhookEndpointRecord,
} from "./types";

export interface UpsertCrmConnectionData {
  teamId: string;
  provider: CrmProvider;
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  scopes: string;
  status: CrmConnectionStatus;
  fieldMappingJson: string;
}

export interface CreateWebhookEndpointData {
  teamId: string;
  targetUrl: string;
  signingSecretEnc: string;
  eventsJson: string;
  active: boolean;
}

export interface CreateDeliveryAttemptData {
  teamId: string;
  endpointId: string;
  eventType: CrmEventType;
  idempotencyKey: string;
  payloadHash: string;
  status: CrmDeliveryStatus;
  httpStatus: number | null;
  attemptCount: number;
  lastError: string | null;
}

export interface CrmSyncRepository {
  listConnections(teamId: string): Promise<CrmConnectionRecord[]>;
  findConnection(
    teamId: string,
    provider: CrmProvider,
  ): Promise<CrmConnectionRecord | null>;
  upsertConnection(data: UpsertCrmConnectionData): Promise<CrmConnectionRecord>;
  revokeConnection(
    teamId: string,
    provider: CrmProvider,
  ): Promise<CrmConnectionRecord | null>;

  listWebhookEndpoints(teamId: string): Promise<CrmWebhookEndpointRecord[]>;
  createWebhookEndpoint(
    data: CreateWebhookEndpointData,
  ): Promise<CrmWebhookEndpointRecord>;

  findDeliveryByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<CrmDeliveryAttemptRecord | null>;
  createDeliveryAttempt(
    data: CreateDeliveryAttemptData,
  ): Promise<CrmDeliveryAttemptRecord>;
  listDeliveryAttempts(
    teamId: string,
    limit?: number,
  ): Promise<CrmDeliveryAttemptRecord[]>;
}

interface PrismaCrmDelegate {
  crmConnection: {
    findMany(args: Record<string, unknown>): Promise<CrmConnectionRecord[]>;
    findUnique(
      args: Record<string, unknown>,
    ): Promise<CrmConnectionRecord | null>;
    upsert(args: Record<string, unknown>): Promise<CrmConnectionRecord>;
    update(args: Record<string, unknown>): Promise<CrmConnectionRecord>;
  };
  crmWebhookEndpoint: {
    findMany(
      args: Record<string, unknown>,
    ): Promise<CrmWebhookEndpointRecord[]>;
    create(args: Record<string, unknown>): Promise<CrmWebhookEndpointRecord>;
  };
  crmDeliveryAttempt: {
    findUnique(
      args: Record<string, unknown>,
    ): Promise<CrmDeliveryAttemptRecord | null>;
    create(args: Record<string, unknown>): Promise<CrmDeliveryAttemptRecord>;
    findMany(
      args: Record<string, unknown>,
    ): Promise<CrmDeliveryAttemptRecord[]>;
  };
}

async function getPrismaClient(): Promise<PrismaCrmDelegate> {
  const { default: prisma } = await import("@/lib/prisma");
  return prisma as unknown as PrismaCrmDelegate;
}

export class PrismaCrmSyncRepository implements CrmSyncRepository {
  constructor(private readonly client?: PrismaCrmDelegate) {}

  private async getClient(): Promise<PrismaCrmDelegate> {
    return this.client ?? getPrismaClient();
  }

  async listConnections(teamId: string): Promise<CrmConnectionRecord[]> {
    const prisma = await this.getClient();
    return prisma.crmConnection.findMany({
      where: { teamId },
      orderBy: { createdAt: "desc" },
    });
  }

  async findConnection(
    teamId: string,
    provider: CrmProvider,
  ): Promise<CrmConnectionRecord | null> {
    const prisma = await this.getClient();
    return prisma.crmConnection.findUnique({
      where: {
        teamId_provider: { teamId, provider },
      },
    });
  }

  async upsertConnection(
    data: UpsertCrmConnectionData,
  ): Promise<CrmConnectionRecord> {
    const prisma = await this.getClient();
    return prisma.crmConnection.upsert({
      where: {
        teamId_provider: {
          teamId: data.teamId,
          provider: data.provider,
        },
      },
      create: {
        teamId: data.teamId,
        provider: data.provider,
        encryptedAccessToken: data.encryptedAccessToken,
        encryptedRefreshToken: data.encryptedRefreshToken,
        scopes: data.scopes,
        status: data.status,
        fieldMappingJson: data.fieldMappingJson,
        version: 1,
      },
      update: {
        encryptedAccessToken: data.encryptedAccessToken,
        encryptedRefreshToken: data.encryptedRefreshToken,
        scopes: data.scopes,
        status: data.status,
        fieldMappingJson: data.fieldMappingJson,
        version: { increment: 1 },
      },
    });
  }

  async revokeConnection(
    teamId: string,
    provider: CrmProvider,
  ): Promise<CrmConnectionRecord | null> {
    const prisma = await this.getClient();
    const existing = await prisma.crmConnection.findUnique({
      where: {
        teamId_provider: { teamId, provider },
      },
    });
    if (!existing) {
      return null;
    }
    return prisma.crmConnection.update({
      where: {
        teamId_provider: { teamId, provider },
      },
      data: {
        status: "REVOKED",
        encryptedAccessToken: "",
        encryptedRefreshToken: null,
        version: { increment: 1 },
      },
    });
  }

  async listWebhookEndpoints(
    teamId: string,
  ): Promise<CrmWebhookEndpointRecord[]> {
    const prisma = await this.getClient();
    return prisma.crmWebhookEndpoint.findMany({
      where: { teamId },
      orderBy: { createdAt: "desc" },
    });
  }

  async createWebhookEndpoint(
    data: CreateWebhookEndpointData,
  ): Promise<CrmWebhookEndpointRecord> {
    const prisma = await this.getClient();
    return prisma.crmWebhookEndpoint.create({
      data: {
        teamId: data.teamId,
        targetUrl: data.targetUrl,
        signingSecretEnc: data.signingSecretEnc,
        eventsJson: data.eventsJson,
        active: data.active,
      },
    });
  }

  async findDeliveryByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<CrmDeliveryAttemptRecord | null> {
    const prisma = await this.getClient();
    return prisma.crmDeliveryAttempt.findUnique({
      where: { idempotencyKey },
    });
  }

  async createDeliveryAttempt(
    data: CreateDeliveryAttemptData,
  ): Promise<CrmDeliveryAttemptRecord> {
    const prisma = await this.getClient();
    return prisma.crmDeliveryAttempt.create({
      data: {
        teamId: data.teamId,
        endpointId: data.endpointId,
        eventType: data.eventType,
        idempotencyKey: data.idempotencyKey,
        payloadHash: data.payloadHash,
        status: data.status,
        httpStatus: data.httpStatus,
        attemptCount: data.attemptCount,
        lastError: data.lastError,
      },
    });
  }

  async listDeliveryAttempts(
    teamId: string,
    limit = 50,
  ): Promise<CrmDeliveryAttemptRecord[]> {
    const prisma = await this.getClient();
    return prisma.crmDeliveryAttempt.findMany({
      where: { teamId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}
