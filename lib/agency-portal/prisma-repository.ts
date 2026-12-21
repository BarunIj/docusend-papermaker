import type {
  AgencyClientWorkspaceRecord,
  AgencyPortalConfigRecord,
} from "./types";

export interface CreatePortalConfigRepoData {
  teamId: string;
  agencyName: string;
  customDomain: string | null;
  domainVerified: boolean;
  verificationToken: string;
  hidePoweredBy: boolean;
  logoUrl: string | null;
  primaryColor: string;
  customSenderDomain: string | null;
  senderVerified: boolean;
}

export interface UpdatePortalConfigRepoData {
  agencyName?: string;
  customDomain?: string | null;
  domainVerified?: boolean;
  verificationToken?: string;
  hidePoweredBy?: boolean;
  logoUrl?: string | null;
  primaryColor?: string;
  customSenderDomain?: string | null;
  senderVerified?: boolean;
}

export interface CreateWorkspaceRepoData {
  agencyTeamId: string;
  clientName: string;
  slug: string;
  brandColor: string | null;
  customLogoUrl: string | null;
  active: boolean;
}

export interface AgencyPortalRepository {
  findConfigByTeamId(teamId: string): Promise<AgencyPortalConfigRecord | null>;
  findConfigByCustomDomain(
    customDomain: string,
  ): Promise<AgencyPortalConfigRecord | null>;
  createConfig(
    data: CreatePortalConfigRepoData,
  ): Promise<AgencyPortalConfigRecord>;
  updateConfigWithVersion(
    teamId: string,
    expectedVersion: number,
    data: UpdatePortalConfigRepoData,
  ): Promise<AgencyPortalConfigRecord | null>;
  listWorkspacesByAgencyTeamId(
    agencyTeamId: string,
  ): Promise<AgencyClientWorkspaceRecord[]>;
  findWorkspaceBySlug(
    agencyTeamId: string,
    slug: string,
  ): Promise<AgencyClientWorkspaceRecord | null>;
  createWorkspace(
    data: CreateWorkspaceRepoData,
  ): Promise<AgencyClientWorkspaceRecord>;
}

interface PrismaLikeClient {
  agencyPortalConfig: {
    findUnique(
      args: Record<string, unknown>,
    ): Promise<AgencyPortalConfigRecord | null>;
    create(args: Record<string, unknown>): Promise<AgencyPortalConfigRecord>;
    updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
  agencyClientWorkspace: {
    findMany(
      args: Record<string, unknown>,
    ): Promise<AgencyClientWorkspaceRecord[]>;
    findUnique(
      args: Record<string, unknown>,
    ): Promise<AgencyClientWorkspaceRecord | null>;
    create(args: Record<string, unknown>): Promise<AgencyClientWorkspaceRecord>;
  };
}

export class PrismaAgencyPortalRepository implements AgencyPortalRepository {
  constructor(private readonly client?: PrismaLikeClient) {}

  private async getPrisma(): Promise<PrismaLikeClient> {
    if (this.client) return this.client;
    const { default: prisma } = await import("@/lib/prisma");
    return prisma as unknown as PrismaLikeClient;
  }

  public async findConfigByTeamId(
    teamId: string,
  ): Promise<AgencyPortalConfigRecord | null> {
    const prisma = await this.getPrisma();
    return prisma.agencyPortalConfig.findUnique({
      where: { teamId },
    });
  }

  public async findConfigByCustomDomain(
    customDomain: string,
  ): Promise<AgencyPortalConfigRecord | null> {
    const prisma = await this.getPrisma();
    return prisma.agencyPortalConfig.findUnique({
      where: { customDomain },
    });
  }

  public async createConfig(
    data: CreatePortalConfigRepoData,
  ): Promise<AgencyPortalConfigRecord> {
    const prisma = await this.getPrisma();
    return prisma.agencyPortalConfig.create({
      data: {
        teamId: data.teamId,
        agencyName: data.agencyName,
        customDomain: data.customDomain,
        domainVerified: data.domainVerified,
        verificationToken: data.verificationToken,
        hidePoweredBy: data.hidePoweredBy,
        logoUrl: data.logoUrl,
        primaryColor: data.primaryColor,
        customSenderDomain: data.customSenderDomain,
        senderVerified: data.senderVerified,
        version: 1,
      },
    });
  }

  public async updateConfigWithVersion(
    teamId: string,
    expectedVersion: number,
    data: UpdatePortalConfigRepoData,
  ): Promise<AgencyPortalConfigRecord | null> {
    const prisma = await this.getPrisma();
    const result = await prisma.agencyPortalConfig.updateMany({
      where: {
        teamId,
        version: expectedVersion,
      },
      data: {
        ...data,
        version: { increment: 1 },
      },
    });

    if (result.count === 0) {
      return null;
    }

    return prisma.agencyPortalConfig.findUnique({
      where: { teamId },
    });
  }

  public async listWorkspacesByAgencyTeamId(
    agencyTeamId: string,
  ): Promise<AgencyClientWorkspaceRecord[]> {
    const prisma = await this.getPrisma();
    return prisma.agencyClientWorkspace.findMany({
      where: { agencyTeamId },
      orderBy: { createdAt: "asc" },
    });
  }

  public async findWorkspaceBySlug(
    agencyTeamId: string,
    slug: string,
  ): Promise<AgencyClientWorkspaceRecord | null> {
    const prisma = await this.getPrisma();
    return prisma.agencyClientWorkspace.findUnique({
      where: {
        agencyTeamId_slug: {
          agencyTeamId,
          slug,
        },
      },
    });
  }

  public async createWorkspace(
    data: CreateWorkspaceRepoData,
  ): Promise<AgencyClientWorkspaceRecord> {
    const prisma = await this.getPrisma();
    return prisma.agencyClientWorkspace.create({
      data: {
        agencyTeamId: data.agencyTeamId,
        clientName: data.clientName,
        slug: data.slug,
        brandColor: data.brandColor,
        customLogoUrl: data.customLogoUrl,
        active: data.active,
        version: 1,
      },
    });
  }
}
