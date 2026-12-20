import {
  BILLING_ENTITLEMENT_STATUSES,
  type BillingEntitlementPayload,
  type BillingEntitlementRecord,
  type BillingEntitlementStatus,
  type ListBillingEntitlementsQuery,
} from "./types";

export interface CreateBillingEntitlementRepoInput {
  teamId: string;
  idempotencyKey: string;
  planTier: string;
  meterKey: string;
  quotaLimit: number;
  usedUnits: number;
  periodStart: Date;
  periodEnd: Date;
  status: BillingEntitlementStatus;
  version: number;
  auditChecksum: string;
  payloadJson: BillingEntitlementPayload;
  createdByUserId: string;
}

export interface UpdateBillingEntitlementRepoInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  nextVersion: number;
  planTier: string;
  quotaLimit: number;
  usedUnits: number;
  periodStart: Date;
  periodEnd: Date;
  status: BillingEntitlementStatus;
  auditChecksum: string;
  payloadJson: BillingEntitlementPayload;
}

export interface BillingEntitlementsRepository {
  findById(
    teamId: string,
    id: string,
  ): Promise<BillingEntitlementRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<BillingEntitlementRecord | null>;
  list(query: ListBillingEntitlementsQuery): Promise<{
    items: BillingEntitlementRecord[];
    total: number;
  }>;
  create(
    input: CreateBillingEntitlementRepoInput,
  ): Promise<BillingEntitlementRecord>;
  updateOptimistic(
    input: UpdateBillingEntitlementRepoInput,
  ): Promise<BillingEntitlementRecord | null>;
  deleteById(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean>;
}

export interface PrismaBillingEntitlementRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  planTier: string;
  meterKey: string;
  quotaLimit: number;
  usedUnits: number;
  periodStart: Date | string;
  periodEnd: Date | string;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface PrismaBillingEntitlementDelegate {
  findFirst(args: {
    where: Record<string, unknown>;
  }): Promise<PrismaBillingEntitlementRow | null>;
  findUnique(args: {
    where: Record<string, unknown>;
  }): Promise<PrismaBillingEntitlementRow | null>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy?:
      Record<string, "asc" | "desc"> | Array<Record<string, "asc" | "desc">>;
    take?: number;
    skip?: number;
  }): Promise<PrismaBillingEntitlementRow[]>;
  count(args: { where: Record<string, unknown> }): Promise<number>;
  create(args: {
    data: Record<string, unknown>;
  }): Promise<PrismaBillingEntitlementRow>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface PrismaClientWithBillingEntitlement {
  billingEntitlement: PrismaBillingEntitlementDelegate;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function normalizeStatus(raw: string): BillingEntitlementStatus {
  const upper = raw.toUpperCase();
  if ((BILLING_ENTITLEMENT_STATUSES as readonly string[]).includes(upper)) {
    return upper as BillingEntitlementStatus;
  }
  return "DEGRADED";
}

function normalizePayload(raw: unknown): BillingEntitlementPayload {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as BillingEntitlementPayload;
  }
  return {};
}

export function mapPrismaRowToRecord(
  row: PrismaBillingEntitlementRow,
): BillingEntitlementRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    planTier: row.planTier,
    meterKey: row.meterKey,
    quotaLimit: row.quotaLimit,
    usedUnits: row.usedUnits,
    periodStart: toIsoString(row.periodStart),
    periodEnd: toIsoString(row.periodEnd),
    status: normalizeStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: normalizePayload(row.payloadJson),
    createdByUserId: row.createdByUserId,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };
}

async function defaultLoadPrismaClient(): Promise<PrismaClientWithBillingEntitlement> {
  const { default: prisma } = await import("@/lib/prisma");
  return prisma as unknown as PrismaClientWithBillingEntitlement;
}

export class PrismaBillingEntitlementsRepository implements BillingEntitlementsRepository {
  private readonly loadPrisma: () => Promise<PrismaClientWithBillingEntitlement>;

  constructor(
    loadPrisma: () => Promise<PrismaClientWithBillingEntitlement> = defaultLoadPrismaClient,
  ) {
    this.loadPrisma = loadPrisma;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<BillingEntitlementRecord | null> {
    const prisma = await this.loadPrisma();
    const row = await prisma.billingEntitlement.findFirst({
      where: { id, teamId },
    });
    return row ? mapPrismaRowToRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<BillingEntitlementRecord | null> {
    const prisma = await this.loadPrisma();
    const row = await prisma.billingEntitlement.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapPrismaRowToRecord(row) : null;
  }

  async list(query: ListBillingEntitlementsQuery): Promise<{
    items: BillingEntitlementRecord[];
    total: number;
  }> {
    const prisma = await this.loadPrisma();
    const where: Record<string, unknown> = {
      teamId: query.teamId,
    };

    if (query.meterKey) {
      where.meterKey = query.meterKey;
    }
    if (query.status) {
      where.status = query.status;
    }
    if (query.planTier) {
      where.planTier = query.planTier;
    }
    if (query.windowStart) {
      where.periodEnd = { gte: new Date(query.windowStart) };
    }
    if (query.windowEnd) {
      where.periodStart = { lte: new Date(query.windowEnd) };
    }

    const [rows, total] = await Promise.all([
      prisma.billingEntitlement.findMany({
        where,
        orderBy: [{ createdAt: "desc" }],
        take: query.limit ?? 50,
        skip: query.offset ?? 0,
      }),
      prisma.billingEntitlement.count({ where }),
    ]);

    return {
      items: rows.map(mapPrismaRowToRecord),
      total,
    };
  }

  async create(
    input: CreateBillingEntitlementRepoInput,
  ): Promise<BillingEntitlementRecord> {
    const prisma = await this.loadPrisma();
    const row = await prisma.billingEntitlement.create({
      data: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        planTier: input.planTier,
        meterKey: input.meterKey,
        quotaLimit: input.quotaLimit,
        usedUnits: input.usedUnits,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
      },
    });
    return mapPrismaRowToRecord(row);
  }

  async updateOptimistic(
    input: UpdateBillingEntitlementRepoInput,
  ): Promise<BillingEntitlementRecord | null> {
    const prisma = await this.loadPrisma();
    const result = await prisma.billingEntitlement.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        planTier: input.planTier,
        quotaLimit: input.quotaLimit,
        usedUnits: input.usedUnits,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        status: input.status,
        version: input.nextVersion,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
      },
    });

    if (result.count === 0) {
      return null;
    }

    const updated = await prisma.billingEntitlement.findFirst({
      where: { id: input.id, teamId: input.teamId },
    });
    return updated ? mapPrismaRowToRecord(updated) : null;
  }

  async deleteById(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean> {
    const prisma = await this.loadPrisma();
    const where: Record<string, unknown> = { id, teamId };
    if (expectedVersion !== undefined) {
      where.version = expectedVersion;
    }
    const result = await prisma.billingEntitlement.deleteMany({ where });
    return result.count > 0;
  }
}
