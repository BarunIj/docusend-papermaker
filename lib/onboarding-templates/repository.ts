import {
  ONBOARDING_PROGRESS_STATUSES,
  type OnboardingProgressRecord,
  type OnboardingProgressStatus,
} from "./types";

export interface CreateOnboardingProgressRepoInput {
  teamId: string;
  idempotencyKey: string;
  templateSlug: string;
  sourceSystem: string;
  currentStep: number;
  totalSteps: number;
  importedItems: number;
  status: OnboardingProgressStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateOnboardingProgressRepoInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  nextVersion: number;
  sourceSystem: string;
  currentStep: number;
  importedItems: number;
  status: OnboardingProgressStatus;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface ListOnboardingProgressRepoInput {
  teamId: string;
  templateSlug?: string;
  status?: OnboardingProgressStatus;
  sourceSystem?: string;
  limit: number;
  offset: number;
}

export interface OnboardingTemplatesRepository {
  findById(
    teamId: string,
    id: string,
  ): Promise<OnboardingProgressRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<OnboardingProgressRecord | null>;
  list(
    params: ListOnboardingProgressRepoInput,
  ): Promise<{ items: OnboardingProgressRecord[]; total: number }>;
  create(
    data: CreateOnboardingProgressRepoInput,
  ): Promise<OnboardingProgressRecord>;
  updateOptimistic(
    params: UpdateOnboardingProgressRepoInput,
  ): Promise<OnboardingProgressRecord | null>;
  delete(params: {
    teamId: string;
    id: string;
    expectedVersion?: number;
  }): Promise<boolean>;
}

export interface PrismaOnboardingProgressRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  templateSlug: string;
  sourceSystem: string;
  currentStep: number;
  totalSteps: number;
  importedItems: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface PrismaOnboardingProgressDelegate {
  findFirst(args: {
    where: Record<string, unknown>;
  }): Promise<PrismaOnboardingProgressRow | null>;
  findUnique(args: {
    where: Record<string, unknown>;
  }): Promise<PrismaOnboardingProgressRow | null>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, unknown>;
    take?: number;
    skip?: number;
  }): Promise<PrismaOnboardingProgressRow[]>;
  count(args: { where: Record<string, unknown> }): Promise<number>;
  create(args: {
    data: Record<string, unknown>;
  }): Promise<PrismaOnboardingProgressRow>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

function normalizeStatus(raw: string): OnboardingProgressStatus {
  if ((ONBOARDING_PROGRESS_STATUSES as readonly string[]).includes(raw)) {
    return raw as OnboardingProgressStatus;
  }
  return "DEGRADED";
}

function normalizePayloadJson(raw: unknown): Record<string, unknown> {
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapPrismaRow(
  row: PrismaOnboardingProgressRow,
): OnboardingProgressRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    templateSlug: row.templateSlug,
    sourceSystem: row.sourceSystem,
    currentStep: row.currentStep,
    totalSteps: row.totalSteps,
    importedItems: row.importedItems,
    status: normalizeStatus(row.status),
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: normalizePayloadJson(row.payloadJson),
    createdByUserId: row.createdByUserId,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };
}

export class PrismaOnboardingTemplatesRepository implements OnboardingTemplatesRepository {
  private readonly injectedDelegate?: PrismaOnboardingProgressDelegate;

  constructor(delegate?: PrismaOnboardingProgressDelegate) {
    this.injectedDelegate = delegate;
  }

  private async getDelegate(): Promise<PrismaOnboardingProgressDelegate> {
    if (this.injectedDelegate) {
      return this.injectedDelegate;
    }
    const mod = await import("@/lib/prisma");
    const prismaClient = mod.default as unknown as {
      onboardingProgress: PrismaOnboardingProgressDelegate;
    };
    return prismaClient.onboardingProgress;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<OnboardingProgressRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? mapPrismaRow(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<OnboardingProgressRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapPrismaRow(row) : null;
  }

  async list(
    params: ListOnboardingProgressRepoInput,
  ): Promise<{ items: OnboardingProgressRecord[]; total: number }> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = {
      teamId: params.teamId,
    };
    if (params.templateSlug) {
      where.templateSlug = params.templateSlug;
    }
    if (params.status) {
      where.status = params.status;
    }
    if (params.sourceSystem) {
      where.sourceSystem = params.sourceSystem;
    }

    const [rows, total] = await Promise.all([
      delegate.findMany({
        where,
        orderBy: { updatedAt: "desc" },
        take: params.limit,
        skip: params.offset,
      }),
      delegate.count({ where }),
    ]);

    return {
      items: rows.map(mapPrismaRow),
      total,
    };
  }

  async create(
    data: CreateOnboardingProgressRepoInput,
  ): Promise<OnboardingProgressRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        templateSlug: data.templateSlug,
        sourceSystem: data.sourceSystem,
        currentStep: data.currentStep,
        totalSteps: data.totalSteps,
        importedItems: data.importedItems,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapPrismaRow(row);
  }

  async updateOptimistic(
    params: UpdateOnboardingProgressRepoInput,
  ): Promise<OnboardingProgressRecord | null> {
    const delegate = await this.getDelegate();
    const updated = await delegate.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: {
        sourceSystem: params.sourceSystem,
        currentStep: params.currentStep,
        importedItems: params.importedItems,
        status: params.status,
        version: params.nextVersion,
        auditChecksum: params.auditChecksum,
        payloadJson: params.payloadJson,
      },
    });

    if (updated.count === 0) {
      return null;
    }

    const row = await delegate.findFirst({
      where: {
        id: params.id,
        teamId: params.teamId,
      },
    });
    return row ? mapPrismaRow(row) : null;
  }

  async delete(params: {
    teamId: string;
    id: string;
    expectedVersion?: number;
  }): Promise<boolean> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = {
      id: params.id,
      teamId: params.teamId,
    };
    if (params.expectedVersion !== undefined) {
      where.version = params.expectedVersion;
    }
    const result = await delegate.deleteMany({ where });
    return result.count > 0;
  }
}
