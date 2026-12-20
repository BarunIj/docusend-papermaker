import { randomUUID } from "node:crypto";
import type {
  AudioCodec,
  AudioMediaSessionRecord,
  AudioSessionStatus,
  ListAudioMediaSessionsFilter,
} from "./types";

export interface CreateAudioMediaSessionPersistenceData {
  id?: string;
  teamId: string;
  idempotencyKey: string;
  locale: string;
  voiceProfile: string;
  codec: AudioCodec;
  ttfaMs: number;
  vadEnabled: boolean;
  status: AudioSessionStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateAudioMediaSessionOptimisticParams {
  teamId: string;
  id: string;
  expectedVersion: number;
  data: {
    locale?: string;
    voiceProfile?: string;
    codec?: AudioCodec;
    ttfaMs?: number;
    vadEnabled?: boolean;
    status?: AudioSessionStatus;
    auditChecksum: string;
    payloadJson?: Record<string, unknown>;
  };
}

export interface VoiceMultimodalRepository {
  findById(teamId: string, id: string): Promise<AudioMediaSessionRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AudioMediaSessionRecord | null>;
  list(
    filter: ListAudioMediaSessionsFilter,
  ): Promise<AudioMediaSessionRecord[]>;
  create(
    data: CreateAudioMediaSessionPersistenceData,
  ): Promise<AudioMediaSessionRecord>;
  updateOptimistic(
    params: UpdateAudioMediaSessionOptimisticParams,
  ): Promise<AudioMediaSessionRecord | null>;
  delete(teamId: string, id: string): Promise<boolean>;
}

interface PrismaAudioMediaSessionRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  locale: string;
  voiceProfile: string;
  codec: string;
  ttfaMs: number;
  vadEnabled: boolean;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PrismaAudioMediaSessionDelegate {
  findFirst(args: {
    where: { id: string; teamId: string };
  }): Promise<PrismaAudioMediaSessionRow | null>;
  findUnique(args: {
    where: {
      teamId_idempotencyKey: { teamId: string; idempotencyKey: string };
    };
  }): Promise<PrismaAudioMediaSessionRow | null>;
  findMany(args: {
    where: { teamId: string; locale?: string; status?: string };
    orderBy: { createdAt: "desc" | "asc" };
    take: number;
    skip: number;
  }): Promise<PrismaAudioMediaSessionRow[]>;
  create(args: {
    data: {
      id?: string;
      teamId: string;
      idempotencyKey: string;
      locale: string;
      voiceProfile: string;
      codec: string;
      ttfaMs: number;
      vadEnabled: boolean;
      status: string;
      version: number;
      auditChecksum: string;
      payloadJson: Record<string, unknown>;
      createdByUserId: string;
    };
  }): Promise<PrismaAudioMediaSessionRow>;
  updateMany(args: {
    where: { id: string; teamId: string; version: number };
    data: {
      locale?: string;
      voiceProfile?: string;
      codec?: string;
      ttfaMs?: number;
      vadEnabled?: boolean;
      status?: string;
      auditChecksum: string;
      payloadJson?: Record<string, unknown>;
      version: { increment: number };
    };
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: { id: string; teamId: string };
  }): Promise<{ count: number }>;
}

export interface PrismaClientLike {
  audioMediaSession: PrismaAudioMediaSessionDelegate;
}

function toRecord(row: PrismaAudioMediaSessionRow): AudioMediaSessionRecord {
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
    locale: row.locale,
    voiceProfile: row.voiceProfile,
    codec: row.codec as AudioCodec,
    ttfaMs: row.ttfaMs,
    vadEnabled: row.vadEnabled,
    status: row.status as AudioSessionStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaVoiceMultimodalRepository implements VoiceMultimodalRepository {
  private readonly getPrismaClient: () => Promise<PrismaClientLike>;

  constructor(getPrismaClient?: () => Promise<PrismaClientLike>) {
    this.getPrismaClient =
      getPrismaClient ??
      (async () => {
        const mod = await import("@/lib/prisma");
        return mod.default as unknown as PrismaClientLike;
      });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<AudioMediaSessionRecord | null> {
    const prisma = await this.getPrismaClient();
    const row = await prisma.audioMediaSession.findFirst({
      where: { id, teamId },
    });
    return row ? toRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AudioMediaSessionRecord | null> {
    const prisma = await this.getPrismaClient();
    const row = await prisma.audioMediaSession.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? toRecord(row) : null;
  }

  async list(
    filter: ListAudioMediaSessionsFilter,
  ): Promise<AudioMediaSessionRecord[]> {
    const prisma = await this.getPrismaClient();
    const rows = await prisma.audioMediaSession.findMany({
      where: {
        teamId: filter.teamId,
        ...(filter.locale ? { locale: filter.locale } : {}),
        ...(filter.status ? { status: filter.status } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: filter.limit ?? 50,
      skip: filter.offset ?? 0,
    });
    return rows.map(toRecord);
  }

  async create(
    data: CreateAudioMediaSessionPersistenceData,
  ): Promise<AudioMediaSessionRecord> {
    const prisma = await this.getPrismaClient();
    const row = await prisma.audioMediaSession.create({
      data: {
        ...(data.id ? { id: data.id } : {}),
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        locale: data.locale,
        voiceProfile: data.voiceProfile,
        codec: data.codec,
        ttfaMs: data.ttfaMs,
        vadEnabled: data.vadEnabled,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return toRecord(row);
  }

  async updateOptimistic(
    params: UpdateAudioMediaSessionOptimisticParams,
  ): Promise<AudioMediaSessionRecord | null> {
    const prisma = await this.getPrismaClient();
    const result = await prisma.audioMediaSession.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: {
        ...(params.data.locale !== undefined
          ? { locale: params.data.locale }
          : {}),
        ...(params.data.voiceProfile !== undefined
          ? { voiceProfile: params.data.voiceProfile }
          : {}),
        ...(params.data.codec !== undefined
          ? { codec: params.data.codec }
          : {}),
        ...(params.data.ttfaMs !== undefined
          ? { ttfaMs: params.data.ttfaMs }
          : {}),
        ...(params.data.vadEnabled !== undefined
          ? { vadEnabled: params.data.vadEnabled }
          : {}),
        ...(params.data.status !== undefined
          ? { status: params.data.status }
          : {}),
        ...(params.data.payloadJson !== undefined
          ? { payloadJson: params.data.payloadJson }
          : {}),
        auditChecksum: params.data.auditChecksum,
        version: { increment: 1 },
      },
    });

    if (result.count === 0) {
      return null;
    }

    const updated = await prisma.audioMediaSession.findFirst({
      where: { id: params.id, teamId: params.teamId },
    });
    return updated ? toRecord(updated) : null;
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getPrismaClient();
    const result = await prisma.audioMediaSession.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}

export class InMemoryVoiceMultimodalRepository implements VoiceMultimodalRepository {
  private readonly records = new Map<string, AudioMediaSessionRecord>();

  async findById(
    teamId: string,
    id: string,
  ): Promise<AudioMediaSessionRecord | null> {
    const rec = this.records.get(id);
    if (!rec || rec.teamId !== teamId) return null;
    return { ...rec, payloadJson: { ...rec.payloadJson } };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AudioMediaSessionRecord | null> {
    for (const rec of this.records.values()) {
      if (rec.teamId === teamId && rec.idempotencyKey === idempotencyKey) {
        return { ...rec, payloadJson: { ...rec.payloadJson } };
      }
    }
    return null;
  }

  async list(
    filter: ListAudioMediaSessionsFilter,
  ): Promise<AudioMediaSessionRecord[]> {
    const filtered = Array.from(this.records.values())
      .filter((rec) => {
        if (rec.teamId !== filter.teamId) return false;
        if (filter.locale && rec.locale !== filter.locale) return false;
        if (filter.status && rec.status !== filter.status) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const offset = filter.offset ?? 0;
    const limit = filter.limit ?? 50;
    return filtered
      .slice(offset, offset + limit)
      .map((rec) => ({ ...rec, payloadJson: { ...rec.payloadJson } }));
  }

  async create(
    data: CreateAudioMediaSessionPersistenceData,
  ): Promise<AudioMediaSessionRecord> {
    const now = new Date();
    const record: AudioMediaSessionRecord = {
      id: data.id ?? `ams_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      locale: data.locale,
      voiceProfile: data.voiceProfile,
      codec: data.codec,
      ttfaMs: data.ttfaMs,
      vadEnabled: data.vadEnabled,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record, payloadJson: { ...record.payloadJson } };
  }

  async updateOptimistic(
    params: UpdateAudioMediaSessionOptimisticParams,
  ): Promise<AudioMediaSessionRecord | null> {
    const existing = this.records.get(params.id);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }

    const updated: AudioMediaSessionRecord = {
      ...existing,
      locale: params.data.locale ?? existing.locale,
      voiceProfile: params.data.voiceProfile ?? existing.voiceProfile,
      codec: params.data.codec ?? existing.codec,
      ttfaMs: params.data.ttfaMs ?? existing.ttfaMs,
      vadEnabled: params.data.vadEnabled ?? existing.vadEnabled,
      status: params.data.status ?? existing.status,
      payloadJson: params.data.payloadJson
        ? { ...params.data.payloadJson }
        : { ...existing.payloadJson },
      auditChecksum: params.data.auditChecksum,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.records.set(updated.id, updated);
    return { ...updated, payloadJson: { ...updated.payloadJson } };
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const existing = this.records.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    return this.records.delete(id);
  }
}
