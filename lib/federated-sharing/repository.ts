import type {
  FederationLinkRecord,
  FederationLinkStatus,
  ListFederationLinksFilter,
} from "./types";

export interface CreateFederationLinkRecordData {
  teamId: string;
  idempotencyKey: string;
  partnerOrgDomain: string;
  negotiatedCaps: string[];
  handshakeLatencyMs: number;
  status: FederationLinkStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateFederationLinkRecordData {
  negotiatedCaps: string[];
  handshakeLatencyMs: number;
  status: FederationLinkStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface FederatedSharingRepository {
  listByTeam(
    filter: ListFederationLinksFilter,
  ): Promise<FederationLinkRecord[]>;
  findById(teamId: string, id: string): Promise<FederationLinkRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<FederationLinkRecord | null>;
  create(data: CreateFederationLinkRecordData): Promise<FederationLinkRecord>;
  updateWithOptimisticLock(params: {
    id: string;
    teamId: string;
    expectedVersion: number;
    data: UpdateFederationLinkRecordData;
  }): Promise<FederationLinkRecord | null>;
  delete(teamId: string, id: string): Promise<boolean>;
}

interface RawEcosystemFederationLinkRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  partnerOrgDomain: string;
  negotiatedCaps: unknown;
  handshakeLatencyMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function toPayloadRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function toFederationStatus(value: string): FederationLinkStatus {
  if (
    value === "ACTIVE" ||
    value === "SUSPENDED" ||
    value === "REVOKED" ||
    value === "DEGRADED"
  ) {
    return value;
  }
  return "DEGRADED";
}

function mapRow(row: RawEcosystemFederationLinkRow): FederationLinkRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    partnerOrgDomain: row.partnerOrgDomain,
    negotiatedCaps: toStringArray(row.negotiatedCaps),
    handshakeLatencyMs: row.handshakeLatencyMs,
    status: toFederationStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: toPayloadRecord(row.payloadJson),
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaFederatedSharingRepository implements FederatedSharingRepository {
  async listByTeam(
    filter: ListFederationLinksFilter,
  ): Promise<FederationLinkRecord[]> {
    const { default: prisma } = await import("@/lib/prisma");
    const where: Record<string, unknown> = { teamId: filter.teamId };
    if (filter.status) {
      where.status = filter.status;
    }
    if (filter.partnerOrgDomain) {
      where.partnerOrgDomain = filter.partnerOrgDomain;
    }
    const rows = await prisma.ecosystemFederationLink.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filter.limit ?? 50,
    });
    return rows.map((row) => mapRow(row as RawEcosystemFederationLinkRow));
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<FederationLinkRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.ecosystemFederationLink.findFirst({
      where: { id, teamId },
    });
    return row ? mapRow(row as RawEcosystemFederationLinkRow) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<FederationLinkRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.ecosystemFederationLink.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? mapRow(row as RawEcosystemFederationLinkRow) : null;
  }

  async create(
    data: CreateFederationLinkRecordData,
  ): Promise<FederationLinkRecord> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.ecosystemFederationLink.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        partnerOrgDomain: data.partnerOrgDomain,
        negotiatedCaps: data.negotiatedCaps,
        handshakeLatencyMs: data.handshakeLatencyMs,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRow(row as RawEcosystemFederationLinkRow);
  }

  async updateWithOptimisticLock(params: {
    id: string;
    teamId: string;
    expectedVersion: number;
    data: UpdateFederationLinkRecordData;
  }): Promise<FederationLinkRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const result = await prisma.ecosystemFederationLink.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: {
        negotiatedCaps: params.data.negotiatedCaps,
        handshakeLatencyMs: params.data.handshakeLatencyMs,
        status: params.data.status,
        version: params.data.version,
        auditChecksum: params.data.auditChecksum,
        payloadJson: params.data.payloadJson,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(params.teamId, params.id);
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const { default: prisma } = await import("@/lib/prisma");
    const result = await prisma.ecosystemFederationLink.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
