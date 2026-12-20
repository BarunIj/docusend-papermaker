import type { Prisma } from "@prisma/client";
import type {
  AiModelLicenseAuditRecord,
  AiModelLicenseUsageEventRecord,
  JsonObject,
} from "./types";

export interface CreateAuditRepoInput {
  teamId: string;
  modelId: string;
  modality: string;
  weightLicense: string;
  commercialSafe: boolean;
  deploymentTier: string;
  vramGb: number;
  costPer1kDocsUsd: number;
  grossMarginPct: number;
  status: string;
  auditDigestHex: string;
  auditMetadataJson: JsonObject;
  idempotencyKey: string | null;
}

export interface UpdateAuditRepoInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  modelId: string;
  modality: string;
  weightLicense: string;
  commercialSafe: boolean;
  deploymentTier: string;
  vramGb: number;
  costPer1kDocsUsd: number;
  grossMarginPct: number;
  status: string;
  auditDigestHex: string;
  auditMetadataJson: JsonObject;
}

export interface CreateUsageEventRepoInput {
  teamId: string;
  auditId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: JsonObject;
}

export interface ListAuditsFilter {
  teamId: string;
  status?: string;
  modelId?: string;
  limit?: number;
}

export interface ListUsageEventsFilter {
  teamId: string;
  auditId?: string;
  limit?: number;
}

export interface AiModelLicensingRepository {
  findAuditById(
    teamId: string,
    id: string,
  ): Promise<AiModelLicenseAuditRecord | null>;
  findAuditByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AiModelLicenseAuditRecord | null>;
  listAudits(filter: ListAuditsFilter): Promise<AiModelLicenseAuditRecord[]>;
  createAudit(input: CreateAuditRepoInput): Promise<AiModelLicenseAuditRecord>;
  updateAuditWithVersion(
    input: UpdateAuditRepoInput,
  ): Promise<AiModelLicenseAuditRecord | null>;
  deleteAuditCascade(teamId: string, id: string): Promise<boolean>;
  appendUsageEvent(
    input: CreateUsageEventRepoInput,
  ): Promise<AiModelLicenseUsageEventRecord>;
  findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AiModelLicenseUsageEventRecord | null>;
  listUsageEvents(
    filter: ListUsageEventsFilter,
  ): Promise<AiModelLicenseUsageEventRecord[]>;
}

function toJsonObject(value: unknown): JsonObject {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as JsonObject;
  }
  return {};
}

function mapPrismaAudit(row: {
  id: string;
  teamId: string;
  modelId: string;
  modality: string;
  weightLicense: string;
  commercialSafe: boolean;
  deploymentTier: string;
  vramGb: number;
  costPer1kDocsUsd: number;
  grossMarginPct: number;
  status: string;
  auditDigestHex: string;
  auditMetadataJson: Prisma.JsonValue;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): AiModelLicenseAuditRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    modelId: row.modelId,
    modality: row.modality,
    weightLicense: row.weightLicense,
    commercialSafe: row.commercialSafe,
    deploymentTier: row.deploymentTier,
    vramGb: row.vramGb,
    costPer1kDocsUsd: row.costPer1kDocsUsd,
    grossMarginPct: row.grossMarginPct,
    status: row.status,
    auditDigestHex: row.auditDigestHex,
    auditMetadataJson: toJsonObject(row.auditMetadataJson),
    idempotencyKey: row.idempotencyKey,
    version: row.version,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapPrismaUsageEvent(row: {
  id: string;
  teamId: string;
  auditId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Prisma.JsonValue;
  createdAt: Date;
}): AiModelLicenseUsageEventRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    auditId: row.auditId,
    actorId: row.actorId,
    eventType: row.eventType,
    units: row.units,
    idempotencyKey: row.idempotencyKey,
    eventHash: row.eventHash,
    metadataJson: toJsonObject(row.metadataJson),
    createdAt: row.createdAt,
  };
}

async function getPrisma() {
  const { default: prisma } = await import("@/lib/prisma");
  return prisma;
}

/**
 * Production PostgreSQL repository backed by Prisma (`aiModelLicenseAudit` and
 * `aiModelLicenseUsageEvent`). Lazy-imports Prisma so tests and build steps do
 * not eagerly instantiate database connections.
 */
export class PrismaAiModelLicensingRepository implements AiModelLicensingRepository {
  async findAuditById(
    teamId: string,
    id: string,
  ): Promise<AiModelLicenseAuditRecord | null> {
    const prisma = await getPrisma();
    const row = await prisma.aiModelLicenseAudit.findFirst({
      where: { id, teamId, deletedAt: null },
    });
    return row ? mapPrismaAudit(row) : null;
  }

  async findAuditByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AiModelLicenseAuditRecord | null> {
    const prisma = await getPrisma();
    const row = await prisma.aiModelLicenseAudit.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    if (!row || row.deletedAt !== null) {
      return null;
    }
    return mapPrismaAudit(row);
  }

  async listAudits(
    filter: ListAuditsFilter,
  ): Promise<AiModelLicenseAuditRecord[]> {
    const prisma = await getPrisma();
    const where: Prisma.AiModelLicenseAuditWhereInput = {
      teamId: filter.teamId,
      deletedAt: null,
    };
    if (filter.status) {
      where.status = filter.status;
    }
    if (filter.modelId) {
      where.modelId = filter.modelId;
    }
    const rows = await prisma.aiModelLicenseAudit.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filter.limit ?? 50,
    });
    return rows.map(mapPrismaAudit);
  }

  async createAudit(
    input: CreateAuditRepoInput,
  ): Promise<AiModelLicenseAuditRecord> {
    const prisma = await getPrisma();
    const row = await prisma.aiModelLicenseAudit.create({
      data: {
        teamId: input.teamId,
        modelId: input.modelId,
        modality: input.modality,
        weightLicense: input.weightLicense,
        commercialSafe: input.commercialSafe,
        deploymentTier: input.deploymentTier,
        vramGb: input.vramGb,
        costPer1kDocsUsd: input.costPer1kDocsUsd,
        grossMarginPct: input.grossMarginPct,
        status: input.status,
        auditDigestHex: input.auditDigestHex,
        auditMetadataJson: input.auditMetadataJson as Prisma.InputJsonValue,
        idempotencyKey: input.idempotencyKey,
        version: 1,
      },
    });
    return mapPrismaAudit(row);
  }

  async updateAuditWithVersion(
    input: UpdateAuditRepoInput,
  ): Promise<AiModelLicenseAuditRecord | null> {
    const prisma = await getPrisma();
    const updated = await prisma.aiModelLicenseAudit.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
        deletedAt: null,
      },
      data: {
        modelId: input.modelId,
        modality: input.modality,
        weightLicense: input.weightLicense,
        commercialSafe: input.commercialSafe,
        deploymentTier: input.deploymentTier,
        vramGb: input.vramGb,
        costPer1kDocsUsd: input.costPer1kDocsUsd,
        grossMarginPct: input.grossMarginPct,
        status: input.status,
        auditDigestHex: input.auditDigestHex,
        auditMetadataJson: input.auditMetadataJson as Prisma.InputJsonValue,
        version: { increment: 1 },
      },
    });
    if (updated.count === 0) {
      return null;
    }
    const fresh = await prisma.aiModelLicenseAudit.findFirst({
      where: { id: input.id, teamId: input.teamId, deletedAt: null },
    });
    return fresh ? mapPrismaAudit(fresh) : null;
  }

  async deleteAuditCascade(teamId: string, id: string): Promise<boolean> {
    const prisma = await getPrisma();
    return prisma.$transaction(async (tx) => {
      await tx.aiModelLicenseUsageEvent.deleteMany({
        where: { teamId, auditId: id },
      });
      const result = await tx.aiModelLicenseAudit.deleteMany({
        where: { id, teamId },
      });
      return result.count > 0;
    });
  }

  async appendUsageEvent(
    input: CreateUsageEventRepoInput,
  ): Promise<AiModelLicenseUsageEventRecord> {
    const prisma = await getPrisma();
    const row = await prisma.aiModelLicenseUsageEvent.create({
      data: {
        teamId: input.teamId,
        auditId: input.auditId,
        actorId: input.actorId,
        eventType: input.eventType,
        units: input.units,
        idempotencyKey: input.idempotencyKey,
        eventHash: input.eventHash,
        metadataJson: input.metadataJson as Prisma.InputJsonValue,
      },
    });
    return mapPrismaUsageEvent(row);
  }

  async findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AiModelLicenseUsageEventRecord | null> {
    const prisma = await getPrisma();
    const row = await prisma.aiModelLicenseUsageEvent.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? mapPrismaUsageEvent(row) : null;
  }

  async listUsageEvents(
    filter: ListUsageEventsFilter,
  ): Promise<AiModelLicenseUsageEventRecord[]> {
    const prisma = await getPrisma();
    const where: Prisma.AiModelLicenseUsageEventWhereInput = {
      teamId: filter.teamId,
    };
    if (filter.auditId) {
      where.auditId = filter.auditId;
    }
    const rows = await prisma.aiModelLicenseUsageEvent.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filter.limit ?? 100,
    });
    return rows.map(mapPrismaUsageEvent);
  }
}

/**
 * In-memory repository strictly for unit tests. Never used in production routes.
 */
export class InMemoryAiModelLicensingRepository implements AiModelLicensingRepository {
  private readonly audits = new Map<string, AiModelLicenseAuditRecord>();
  private readonly usageEvents = new Map<
    string,
    AiModelLicenseUsageEventRecord
  >();
  private seq = 0;

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${this.seq}`;
  }

  async findAuditById(
    teamId: string,
    id: string,
  ): Promise<AiModelLicenseAuditRecord | null> {
    const record = this.audits.get(id);
    if (!record || record.teamId !== teamId || record.deletedAt !== null) {
      return null;
    }
    return { ...record };
  }

  async findAuditByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AiModelLicenseAuditRecord | null> {
    for (const record of this.audits.values()) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey &&
        record.deletedAt === null
      ) {
        return { ...record };
      }
    }
    return null;
  }

  async listAudits(
    filter: ListAuditsFilter,
  ): Promise<AiModelLicenseAuditRecord[]> {
    const matches = Array.from(this.audits.values()).filter((record) => {
      if (record.teamId !== filter.teamId || record.deletedAt !== null) {
        return false;
      }
      if (filter.status && record.status !== filter.status) {
        return false;
      }
      if (filter.modelId && record.modelId !== filter.modelId) {
        return false;
      }
      return true;
    });
    matches.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return matches.slice(0, filter.limit ?? 50).map((r) => ({ ...r }));
  }

  async createAudit(
    input: CreateAuditRepoInput,
  ): Promise<AiModelLicenseAuditRecord> {
    if (input.idempotencyKey) {
      const existing = await this.findAuditByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        return existing;
      }
    }
    const now = new Date();
    const record: AiModelLicenseAuditRecord = {
      id: this.nextId("audit"),
      teamId: input.teamId,
      modelId: input.modelId,
      modality: input.modality,
      weightLicense: input.weightLicense,
      commercialSafe: input.commercialSafe,
      deploymentTier: input.deploymentTier,
      vramGb: input.vramGb,
      costPer1kDocsUsd: input.costPer1kDocsUsd,
      grossMarginPct: input.grossMarginPct,
      status: input.status,
      auditDigestHex: input.auditDigestHex,
      auditMetadataJson: { ...input.auditMetadataJson },
      idempotencyKey: input.idempotencyKey,
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.audits.set(record.id, record);
    return { ...record };
  }

  async updateAuditWithVersion(
    input: UpdateAuditRepoInput,
  ): Promise<AiModelLicenseAuditRecord | null> {
    const existing = this.audits.get(input.id);
    if (
      !existing ||
      existing.teamId !== input.teamId ||
      existing.deletedAt !== null ||
      existing.version !== input.expectedVersion
    ) {
      return null;
    }
    const updated: AiModelLicenseAuditRecord = {
      ...existing,
      modelId: input.modelId,
      modality: input.modality,
      weightLicense: input.weightLicense,
      commercialSafe: input.commercialSafe,
      deploymentTier: input.deploymentTier,
      vramGb: input.vramGb,
      costPer1kDocsUsd: input.costPer1kDocsUsd,
      grossMarginPct: input.grossMarginPct,
      status: input.status,
      auditDigestHex: input.auditDigestHex,
      auditMetadataJson: { ...input.auditMetadataJson },
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.audits.set(updated.id, updated);
    return { ...updated };
  }

  async deleteAuditCascade(teamId: string, id: string): Promise<boolean> {
    const existing = this.audits.get(id);
    if (!existing || existing.teamId !== teamId) {
      return false;
    }
    this.audits.delete(id);
    for (const [eventId, event] of this.usageEvents.entries()) {
      if (event.teamId === teamId && event.auditId === id) {
        this.usageEvents.delete(eventId);
      }
    }
    return true;
  }

  async appendUsageEvent(
    input: CreateUsageEventRepoInput,
  ): Promise<AiModelLicenseUsageEventRecord> {
    const existing = await this.findUsageEventByIdempotencyKey(
      input.teamId,
      input.idempotencyKey,
    );
    if (existing) {
      return existing;
    }
    const record: AiModelLicenseUsageEventRecord = {
      id: this.nextId("evt"),
      teamId: input.teamId,
      auditId: input.auditId,
      actorId: input.actorId,
      eventType: input.eventType,
      units: input.units,
      idempotencyKey: input.idempotencyKey,
      eventHash: input.eventHash,
      metadataJson: { ...input.metadataJson },
      createdAt: new Date(),
    };
    this.usageEvents.set(record.id, record);
    return { ...record };
  }

  async findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AiModelLicenseUsageEventRecord | null> {
    for (const event of this.usageEvents.values()) {
      if (event.teamId === teamId && event.idempotencyKey === idempotencyKey) {
        return { ...event };
      }
    }
    return null;
  }

  async listUsageEvents(
    filter: ListUsageEventsFilter,
  ): Promise<AiModelLicenseUsageEventRecord[]> {
    const matches = Array.from(this.usageEvents.values()).filter((event) => {
      if (event.teamId !== filter.teamId) {
        return false;
      }
      if (filter.auditId && event.auditId !== filter.auditId) {
        return false;
      }
      return true;
    });
    matches.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return matches.slice(0, filter.limit ?? 100).map((e) => ({ ...e }));
  }
}
