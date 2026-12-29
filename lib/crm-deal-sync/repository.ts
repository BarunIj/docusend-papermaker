import { randomUUID } from "node:crypto";
import {
  type AppendUsageEventInput,
  CrmDealSyncError,
  type CrmDealSyncRecordDTO,
  type CrmDealSyncRepository,
  type CrmDealSyncUsageEventDTO,
  type CrmProvider,
  type DealHealthNote,
  type ListSyncRecordsFilter,
  type SyncDirection,
  type SyncStatus,
  type UpdateCrmDealSyncInput,
  type UpsertCrmDealSyncInput,
} from "./types";

function asStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}

function asHealthNotes(value: unknown): DealHealthNote[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (item): item is DealHealthNote =>
      Boolean(item) &&
      typeof item === "object" &&
      "code" in item &&
      "rule" in item,
  );
}

function asMetadataRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return { ...(value as Record<string, unknown>) };
}

function mapPrismaRecord(row: {
  id: string;
  teamId: string;
  provider: string;
  dealId: string;
  canonicalEmailHash: string;
  contactEmailMasked: string;
  dealStage: string;
  syncDirection: string;
  status: string;
  piiMappingJson: unknown;
  healthNotesJson: unknown;
  payloadDigestHex: string;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): CrmDealSyncRecordDTO {
  return {
    id: row.id,
    teamId: row.teamId,
    provider: row.provider as CrmProvider,
    dealId: row.dealId,
    canonicalEmailHash: row.canonicalEmailHash,
    contactEmailMasked: row.contactEmailMasked,
    dealStage: row.dealStage,
    syncDirection: row.syncDirection as SyncDirection,
    status: row.status as SyncStatus,
    piiMappingJson: asStringRecord(row.piiMappingJson),
    healthNotesJson: asHealthNotes(row.healthNotesJson),
    payloadDigestHex: row.payloadDigestHex,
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
  syncRecordId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: unknown;
  createdAt: Date;
}): CrmDealSyncUsageEventDTO {
  return {
    id: row.id,
    teamId: row.teamId,
    syncRecordId: row.syncRecordId,
    actorId: row.actorId,
    eventType: row.eventType,
    units: row.units,
    idempotencyKey: row.idempotencyKey,
    eventHash: row.eventHash,
    metadataJson: asMetadataRecord(row.metadataJson),
    createdAt: row.createdAt,
  };
}

/**
 * Production PostgreSQL repository backed by Prisma (`CrmDealSyncRecord` &
 * `CrmDealSyncUsageEvent`). Uses lazy dynamic import of `@/lib/prisma`.
 */
export class PrismaCrmDealSyncRepository implements CrmDealSyncRepository {
  private async getClient() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma;
  }

  async listByTeam(
    filter: ListSyncRecordsFilter,
  ): Promise<CrmDealSyncRecordDTO[]> {
    const prisma = await this.getClient();
    const rows = await prisma.crmDealSyncRecord.findMany({
      where: {
        teamId: filter.teamId,
        ...(filter.provider ? { provider: filter.provider } : {}),
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.dealId ? { dealId: filter.dealId } : {}),
        ...(filter.includeDeleted ? {} : { deletedAt: null }),
      },
      orderBy: { updatedAt: "desc" },
      take: Math.min(Math.max(filter.limit ?? 50, 1), 200),
    });
    return rows.map(mapPrismaRecord);
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<CrmDealSyncRecordDTO | null> {
    const prisma = await this.getClient();
    const row = await prisma.crmDealSyncRecord.findFirst({
      where: { id, teamId },
    });
    return row ? mapPrismaRecord(row) : null;
  }

  async findByCanonicalDeal(
    teamId: string,
    canonicalEmailHash: string,
    dealId: string,
  ): Promise<CrmDealSyncRecordDTO | null> {
    const prisma = await this.getClient();
    const row = await prisma.crmDealSyncRecord.findUnique({
      where: {
        teamId_canonicalEmailHash_dealId: {
          teamId,
          canonicalEmailHash,
          dealId,
        },
      },
    });
    return row ? mapPrismaRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CrmDealSyncRecordDTO | null> {
    const prisma = await this.getClient();
    const row = await prisma.crmDealSyncRecord.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapPrismaRecord(row) : null;
  }

  async create(input: UpsertCrmDealSyncInput): Promise<CrmDealSyncRecordDTO> {
    const prisma = await this.getClient();
    const row = await prisma.crmDealSyncRecord.create({
      data: {
        teamId: input.teamId,
        provider: input.provider,
        dealId: input.dealId,
        canonicalEmailHash: input.canonicalEmailHash,
        contactEmailMasked: input.contactEmailMasked,
        dealStage: input.dealStage,
        syncDirection: input.syncDirection,
        status: input.status,
        piiMappingJson: input.piiMappingJson,
        healthNotesJson: input.healthNotesJson as unknown as object[],
        payloadDigestHex: input.payloadDigestHex,
        idempotencyKey: input.idempotencyKey,
        version: 1,
      },
    });
    return mapPrismaRecord(row);
  }

  async updateByIdOptimistic(
    input: UpdateCrmDealSyncInput,
  ): Promise<CrmDealSyncRecordDTO> {
    const prisma = await this.getClient();
    const result = await prisma.crmDealSyncRecord.updateMany({
      where: {
        id: input.id,
        teamId: input.teamId,
        version: input.expectedVersion,
        deletedAt: null,
      },
      data: {
        ...(input.dealStage !== undefined
          ? { dealStage: input.dealStage }
          : {}),
        ...(input.syncDirection !== undefined
          ? { syncDirection: input.syncDirection }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.piiMappingJson !== undefined
          ? { piiMappingJson: input.piiMappingJson }
          : {}),
        ...(input.healthNotesJson !== undefined
          ? { healthNotesJson: input.healthNotesJson as unknown as object[] }
          : {}),
        ...(input.payloadDigestHex !== undefined
          ? { payloadDigestHex: input.payloadDigestHex }
          : {}),
        version: { increment: 1 },
      },
    });

    if (result.count === 0) {
      const existing = await prisma.crmDealSyncRecord.findFirst({
        where: { id: input.id, teamId: input.teamId },
      });
      if (!existing || existing.deletedAt !== null) {
        throw new CrmDealSyncError(
          404,
          "SYNC_RECORD_NOT_FOUND",
          "CRM deal sync record not found or has been deleted.",
        );
      }
      throw new CrmDealSyncError(
        409,
        "VERSION_CONFLICT",
        `Optimistic locking conflict: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
      );
    }

    const updated = await prisma.crmDealSyncRecord.findFirstOrThrow({
      where: { id: input.id, teamId: input.teamId },
    });
    return mapPrismaRecord(updated);
  }

  async softDeleteCascading(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getClient();
    const existing = await prisma.crmDealSyncRecord.findFirst({
      where: { id, teamId, deletedAt: null },
      select: { id: true },
    });
    if (!existing) {
      return false;
    }

    await prisma.$transaction([
      prisma.crmDealSyncUsageEvent.deleteMany({
        where: { teamId, syncRecordId: id },
      }),
      prisma.crmDealSyncRecord.update({
        where: { id },
        data: { deletedAt: new Date(), version: { increment: 1 } },
      }),
    ]);

    return true;
  }

  async appendUsageEvent(
    input: AppendUsageEventInput,
  ): Promise<CrmDealSyncUsageEventDTO> {
    const prisma = await this.getClient();
    const existing = await prisma.crmDealSyncUsageEvent.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
        },
      },
    });
    if (existing) {
      return mapPrismaUsageEvent(existing);
    }
    const row = await prisma.crmDealSyncUsageEvent.create({
      data: {
        teamId: input.teamId,
        syncRecordId: input.syncRecordId,
        actorId: input.actorId,
        eventType: input.eventType,
        units: input.units ?? 1,
        idempotencyKey: input.idempotencyKey,
        eventHash: input.eventHash,
        metadataJson: input.metadataJson ?? {},
      },
    });
    return mapPrismaUsageEvent(row);
  }

  async listUsageEvents(
    teamId: string,
    syncRecordId?: string,
  ): Promise<CrmDealSyncUsageEventDTO[]> {
    const prisma = await this.getClient();
    const rows = await prisma.crmDealSyncUsageEvent.findMany({
      where: {
        teamId,
        ...(syncRecordId ? { syncRecordId } : {}),
      },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapPrismaUsageEvent);
  }
}

/**
 * In-memory repository implementation for unit tests only.
 */
export class InMemoryCrmDealSyncRepository implements CrmDealSyncRepository {
  private readonly records = new Map<string, CrmDealSyncRecordDTO>();
  private readonly usageEvents = new Map<string, CrmDealSyncUsageEventDTO>();

  private cloneRecord(record: CrmDealSyncRecordDTO): CrmDealSyncRecordDTO {
    return {
      ...record,
      piiMappingJson: { ...record.piiMappingJson },
      healthNotesJson: record.healthNotesJson.map((n) => ({ ...n })),
      deletedAt: record.deletedAt ? new Date(record.deletedAt.getTime()) : null,
      createdAt: new Date(record.createdAt.getTime()),
      updatedAt: new Date(record.updatedAt.getTime()),
    };
  }

  private cloneUsageEvent(
    event: CrmDealSyncUsageEventDTO,
  ): CrmDealSyncUsageEventDTO {
    return {
      ...event,
      metadataJson: { ...event.metadataJson },
      createdAt: new Date(event.createdAt.getTime()),
    };
  }

  async listByTeam(
    filter: ListSyncRecordsFilter,
  ): Promise<CrmDealSyncRecordDTO[]> {
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    return Array.from(this.records.values())
      .filter((r) => {
        if (r.teamId !== filter.teamId) return false;
        if (!filter.includeDeleted && r.deletedAt !== null) return false;
        if (filter.provider && r.provider !== filter.provider) return false;
        if (filter.status && r.status !== filter.status) return false;
        if (filter.dealId && r.dealId !== filter.dealId) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .slice(0, limit)
      .map((r) => this.cloneRecord(r));
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<CrmDealSyncRecordDTO | null> {
    const record = this.records.get(id);
    if (!record || record.teamId !== teamId) return null;
    return this.cloneRecord(record);
  }

  async findByCanonicalDeal(
    teamId: string,
    canonicalEmailHash: string,
    dealId: string,
  ): Promise<CrmDealSyncRecordDTO | null> {
    for (const record of this.records.values()) {
      if (
        record.teamId === teamId &&
        record.canonicalEmailHash === canonicalEmailHash &&
        record.dealId === dealId
      ) {
        return this.cloneRecord(record);
      }
    }
    return null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CrmDealSyncRecordDTO | null> {
    for (const record of this.records.values()) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey
      ) {
        return this.cloneRecord(record);
      }
    }
    return null;
  }

  async create(input: UpsertCrmDealSyncInput): Promise<CrmDealSyncRecordDTO> {
    const existingCanonical = await this.findByCanonicalDeal(
      input.teamId,
      input.canonicalEmailHash,
      input.dealId,
    );
    if (existingCanonical) {
      throw new CrmDealSyncError(
        409,
        "DUPLICATE_CANONICAL_CONTACT_DEAL",
        "A sync record already exists for this canonical contact email and dealId.",
      );
    }
    if (input.idempotencyKey) {
      const existingKey = await this.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existingKey) {
        return existingKey;
      }
    }
    const now = new Date();
    const record: CrmDealSyncRecordDTO = {
      id: `sync_${randomUUID().slice(0, 12)}`,
      teamId: input.teamId,
      provider: input.provider,
      dealId: input.dealId,
      canonicalEmailHash: input.canonicalEmailHash,
      contactEmailMasked: input.contactEmailMasked,
      dealStage: input.dealStage,
      syncDirection: input.syncDirection,
      status: input.status,
      piiMappingJson: { ...input.piiMappingJson },
      healthNotesJson: input.healthNotesJson.map((n) => ({ ...n })),
      payloadDigestHex: input.payloadDigestHex,
      idempotencyKey: input.idempotencyKey,
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return this.cloneRecord(record);
  }

  async updateByIdOptimistic(
    input: UpdateCrmDealSyncInput,
  ): Promise<CrmDealSyncRecordDTO> {
    const existing = this.records.get(input.id);
    if (
      !existing ||
      existing.teamId !== input.teamId ||
      existing.deletedAt !== null
    ) {
      throw new CrmDealSyncError(
        404,
        "SYNC_RECORD_NOT_FOUND",
        "CRM deal sync record not found or has been deleted.",
      );
    }
    if (existing.version !== input.expectedVersion) {
      throw new CrmDealSyncError(
        409,
        "VERSION_CONFLICT",
        `Optimistic locking conflict: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
      );
    }
    const updated: CrmDealSyncRecordDTO = {
      ...existing,
      dealStage: input.dealStage ?? existing.dealStage,
      syncDirection: input.syncDirection ?? existing.syncDirection,
      status: input.status ?? existing.status,
      piiMappingJson: input.piiMappingJson
        ? { ...input.piiMappingJson }
        : { ...existing.piiMappingJson },
      healthNotesJson: input.healthNotesJson
        ? input.healthNotesJson.map((n) => ({ ...n }))
        : existing.healthNotesJson.map((n) => ({ ...n })),
      payloadDigestHex: input.payloadDigestHex ?? existing.payloadDigestHex,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.records.set(updated.id, updated);
    return this.cloneRecord(updated);
  }

  async softDeleteCascading(teamId: string, id: string): Promise<boolean> {
    const existing = this.records.get(id);
    if (
      !existing ||
      existing.teamId !== teamId ||
      existing.deletedAt !== null
    ) {
      return false;
    }
    existing.deletedAt = new Date();
    existing.version += 1;
    existing.updatedAt = new Date();
    this.records.set(id, existing);

    for (const [eventId, event] of this.usageEvents.entries()) {
      if (event.teamId === teamId && event.syncRecordId === id) {
        this.usageEvents.delete(eventId);
      }
    }
    return true;
  }

  async appendUsageEvent(
    input: AppendUsageEventInput,
  ): Promise<CrmDealSyncUsageEventDTO> {
    for (const existing of this.usageEvents.values()) {
      if (
        existing.teamId === input.teamId &&
        existing.idempotencyKey === input.idempotencyKey
      ) {
        return this.cloneUsageEvent(existing);
      }
    }
    const event: CrmDealSyncUsageEventDTO = {
      id: `evt_${randomUUID().slice(0, 12)}`,
      teamId: input.teamId,
      syncRecordId: input.syncRecordId,
      actorId: input.actorId,
      eventType: input.eventType,
      units: input.units ?? 1,
      idempotencyKey: input.idempotencyKey,
      eventHash: input.eventHash,
      metadataJson: { ...(input.metadataJson ?? {}) },
      createdAt: new Date(),
    };
    this.usageEvents.set(event.id, event);
    return this.cloneUsageEvent(event);
  }

  async listUsageEvents(
    teamId: string,
    syncRecordId?: string,
  ): Promise<CrmDealSyncUsageEventDTO[]> {
    return Array.from(this.usageEvents.values())
      .filter((e) => {
        if (e.teamId !== teamId) return false;
        if (syncRecordId && e.syncRecordId !== syncRecordId) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((e) => this.cloneUsageEvent(e));
  }
}
