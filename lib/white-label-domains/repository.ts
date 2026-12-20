import type {
  CreateCertPersistenceInput,
  CreateDomainPersistenceInput,
  UpdateDomainPersistenceInput,
  WhiteLabelDomainCertRecord,
  WhiteLabelDomainRecord,
  WhiteLabelDomainStatus,
  WhiteLabelTlsStatus,
} from "./types";

export interface WhiteLabelDomainListFilter {
  status?: string;
  hostname?: string;
}

export interface WhiteLabelDomainRepository {
  findById(teamId: string, id: string): Promise<WhiteLabelDomainRecord | null>;
  findByHostname(
    teamId: string,
    hostname: string,
  ): Promise<WhiteLabelDomainRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<WhiteLabelDomainRecord | null>;
  listByTeam(
    teamId: string,
    filter?: WhiteLabelDomainListFilter,
  ): Promise<WhiteLabelDomainRecord[]>;
  create(data: CreateDomainPersistenceInput): Promise<WhiteLabelDomainRecord>;
  updateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateDomainPersistenceInput,
  ): Promise<WhiteLabelDomainRecord | null>;
  addCertificate(
    data: CreateCertPersistenceInput,
  ): Promise<WhiteLabelDomainCertRecord>;
  listCertificates(
    teamId: string,
    domainId: string,
  ): Promise<WhiteLabelDomainCertRecord[]>;
  deleteCascade(teamId: string, id: string): Promise<boolean>;
}

interface RawPrismaCertRow {
  id: string;
  domainId: string;
  teamId: string;
  fingerprintSha256: string;
  issuer: string;
  expiresAt: Date | string;
  createdAt: Date | string;
}

interface RawPrismaDomainRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  hostname: string;
  verificationToken: string;
  dnsVerified: boolean;
  tlsStatus: string;
  isolateMemoryMb: number;
  isolateCpuMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  certificates?: RawPrismaCertRow[];
}

export interface PrismaWhiteLabelDomainDelegate {
  findFirst(args: {
    where: Record<string, unknown>;
    include?: { certificates?: boolean | { orderBy?: Record<string, string> } };
  }): Promise<RawPrismaDomainRow | null>;
  findMany(args: {
    where: Record<string, unknown>;
    include?: { certificates?: boolean | { orderBy?: Record<string, string> } };
    orderBy?: Record<string, string>;
  }): Promise<RawPrismaDomainRow[]>;
  create(args: {
    data: Record<string, unknown>;
    include?: { certificates?: boolean | { orderBy?: Record<string, string> } };
  }): Promise<RawPrismaDomainRow>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface PrismaWhiteLabelDomainCertDelegate {
  create(args: { data: Record<string, unknown> }): Promise<RawPrismaCertRow>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, string>;
  }): Promise<RawPrismaCertRow[]>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface PrismaWhiteLabelDomainClient {
  whiteLabelDomain: PrismaWhiteLabelDomainDelegate;
  whiteLabelDomainCert: PrismaWhiteLabelDomainCertDelegate;
  $transaction?: <T>(
    fn: (tx: PrismaWhiteLabelDomainClient) => Promise<T>,
  ) => Promise<T>;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function mapCertRow(row: RawPrismaCertRow): WhiteLabelDomainCertRecord {
  return {
    id: row.id,
    domainId: row.domainId,
    teamId: row.teamId,
    fingerprintSha256: row.fingerprintSha256,
    issuer: row.issuer,
    expiresAt: toDate(row.expiresAt),
    createdAt: toDate(row.createdAt),
  };
}

function mapDomainRow(row: RawPrismaDomainRow): WhiteLabelDomainRecord {
  const payload =
    row.payloadJson &&
    typeof row.payloadJson === "object" &&
    !Array.isArray(row.payloadJson)
      ? (row.payloadJson as Record<string, unknown>)
      : {};

  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    hostname: row.hostname,
    verificationToken: row.verificationToken,
    dnsVerified: Boolean(row.dnsVerified),
    tlsStatus: row.tlsStatus as WhiteLabelTlsStatus,
    isolateMemoryMb: row.isolateMemoryMb,
    isolateCpuMs: row.isolateCpuMs,
    status: row.status as WhiteLabelDomainStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: toDate(row.createdAt),
    updatedAt: toDate(row.updatedAt),
    certificates: (row.certificates ?? []).map(mapCertRow),
  };
}

export class PrismaWhiteLabelDomainRepository implements WhiteLabelDomainRepository {
  private clientPromise: Promise<PrismaWhiteLabelDomainClient> | null = null;

  constructor(private readonly injectedClient?: PrismaWhiteLabelDomainClient) {}

  private async getClient(): Promise<PrismaWhiteLabelDomainClient> {
    if (this.injectedClient) {
      return this.injectedClient;
    }
    if (!this.clientPromise) {
      this.clientPromise = import("@/lib/prisma").then(
        (mod) => mod.default as unknown as PrismaWhiteLabelDomainClient,
      );
    }
    return this.clientPromise;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<WhiteLabelDomainRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.whiteLabelDomain.findFirst({
      where: { id, teamId },
      include: { certificates: { orderBy: { createdAt: "desc" } } },
    });
    return row ? mapDomainRow(row) : null;
  }

  async findByHostname(
    teamId: string,
    hostname: string,
  ): Promise<WhiteLabelDomainRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.whiteLabelDomain.findFirst({
      where: { teamId, hostname: hostname.trim().toLowerCase() },
      include: { certificates: { orderBy: { createdAt: "desc" } } },
    });
    return row ? mapDomainRow(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<WhiteLabelDomainRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.whiteLabelDomain.findFirst({
      where: { teamId, idempotencyKey },
      include: { certificates: { orderBy: { createdAt: "desc" } } },
    });
    return row ? mapDomainRow(row) : null;
  }

  async listByTeam(
    teamId: string,
    filter?: WhiteLabelDomainListFilter,
  ): Promise<WhiteLabelDomainRecord[]> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = { teamId };
    if (filter?.status) {
      where.status = filter.status;
    }
    if (filter?.hostname) {
      where.hostname = filter.hostname.trim().toLowerCase();
    }
    const rows = await prisma.whiteLabelDomain.findMany({
      where,
      include: { certificates: { orderBy: { createdAt: "desc" } } },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapDomainRow);
  }

  async create(
    data: CreateDomainPersistenceInput,
  ): Promise<WhiteLabelDomainRecord> {
    const prisma = await this.getClient();
    const row = await prisma.whiteLabelDomain.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        hostname: data.hostname,
        verificationToken: data.verificationToken,
        dnsVerified: data.dnsVerified,
        tlsStatus: data.tlsStatus,
        isolateMemoryMb: data.isolateMemoryMb,
        isolateCpuMs: data.isolateCpuMs,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
      include: { certificates: { orderBy: { createdAt: "desc" } } },
    });
    return mapDomainRow(row);
  }

  async updateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateDomainPersistenceInput,
  ): Promise<WhiteLabelDomainRecord | null> {
    const prisma = await this.getClient();
    const updateData: Record<string, unknown> = {
      version: expectedVersion + 1,
      auditChecksum: data.auditChecksum,
    };
    if (data.dnsVerified !== undefined) {
      updateData.dnsVerified = data.dnsVerified;
    }
    if (data.tlsStatus !== undefined) {
      updateData.tlsStatus = data.tlsStatus;
    }
    if (data.isolateMemoryMb !== undefined) {
      updateData.isolateMemoryMb = data.isolateMemoryMb;
    }
    if (data.isolateCpuMs !== undefined) {
      updateData.isolateCpuMs = data.isolateCpuMs;
    }
    if (data.status !== undefined) {
      updateData.status = data.status;
    }
    if (data.payloadJson !== undefined) {
      updateData.payloadJson = data.payloadJson;
    }

    const result = await prisma.whiteLabelDomain.updateMany({
      where: { id, teamId, version: expectedVersion },
      data: updateData,
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(teamId, id);
  }

  async addCertificate(
    data: CreateCertPersistenceInput,
  ): Promise<WhiteLabelDomainCertRecord> {
    const prisma = await this.getClient();
    const row = await prisma.whiteLabelDomainCert.create({
      data: {
        domainId: data.domainId,
        teamId: data.teamId,
        fingerprintSha256: data.fingerprintSha256,
        issuer: data.issuer,
        expiresAt: data.expiresAt,
      },
    });
    return mapCertRow(row);
  }

  async listCertificates(
    teamId: string,
    domainId: string,
  ): Promise<WhiteLabelDomainCertRecord[]> {
    const prisma = await this.getClient();
    const rows = await prisma.whiteLabelDomainCert.findMany({
      where: { teamId, domainId },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapCertRow);
  }

  async deleteCascade(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getClient();
    const runDelete = async (
      tx: PrismaWhiteLabelDomainClient,
    ): Promise<boolean> => {
      await tx.whiteLabelDomainCert.deleteMany({
        where: { teamId, domainId: id },
      });
      const deleted = await tx.whiteLabelDomain.deleteMany({
        where: { id, teamId },
      });
      return deleted.count > 0;
    };

    if (typeof prisma.$transaction === "function") {
      return prisma.$transaction(runDelete);
    }
    return runDelete(prisma);
  }
}
