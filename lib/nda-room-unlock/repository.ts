import { randomUUID } from "node:crypto";
import type {
  ComplianceStandard,
  CreateGateRepoInput,
  CreateUsageEventRepoInput,
  GateStatus,
  NdaRoomUnlockGateRecord,
  NdaRoomUnlockRepository,
  NdaRoomUnlockUsageEventRecord,
  RedlineFinding,
  SignerEntry,
  UpdateGateRepoInput,
} from "./types";

interface PrismaGateRow {
  id: string;
  teamId: string;
  dataroomId: string;
  ndaTemplateHash: string;
  requiredQuorum: number;
  signedCount: number;
  status: string;
  complianceStandard: string;
  signersJson: unknown;
  redlineFindingsJson: unknown;
  aclGrantTokenHash: string | null;
  unlockedAt: Date | null;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface PrismaUsageEventRow {
  id: string;
  teamId: string;
  gateId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: unknown;
  createdAt: Date;
}

export interface PrismaNdaRoomUnlockClient {
  ndaRoomUnlockGate: {
    findFirst: (args: Record<string, unknown>) => Promise<PrismaGateRow | null>;
    findMany: (args: Record<string, unknown>) => Promise<PrismaGateRow[]>;
    create: (args: Record<string, unknown>) => Promise<PrismaGateRow>;
    updateMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
    deleteMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
  ndaRoomUnlockUsageEvent: {
    create: (args: Record<string, unknown>) => Promise<PrismaUsageEventRow>;
    findMany: (args: Record<string, unknown>) => Promise<PrismaUsageEventRow[]>;
    findFirst: (
      args: Record<string, unknown>,
    ) => Promise<PrismaUsageEventRow | null>;
    deleteMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
}

function asArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function mapGateRow(row: PrismaGateRow): NdaRoomUnlockGateRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    dataroomId: row.dataroomId,
    ndaTemplateHash: row.ndaTemplateHash,
    requiredQuorum: row.requiredQuorum,
    signedCount: row.signedCount,
    status: row.status as GateStatus,
    complianceStandard: row.complianceStandard as ComplianceStandard,
    signers: asArray<SignerEntry>(row.signersJson),
    redlineFindings: asArray<RedlineFinding>(row.redlineFindingsJson),
    aclGrantTokenHash: row.aclGrantTokenHash,
    unlockedAt: row.unlockedAt,
    idempotencyKey: row.idempotencyKey,
    version: row.version,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapUsageEventRow(
  row: PrismaUsageEventRow,
): NdaRoomUnlockUsageEventRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    gateId: row.gateId,
    actorId: row.actorId,
    eventType: row.eventType,
    units: row.units,
    idempotencyKey: row.idempotencyKey,
    eventHash: row.eventHash,
    metadata: asRecord(row.metadataJson),
    createdAt: row.createdAt,
  };
}

export class PrismaNdaRoomUnlockRepository implements NdaRoomUnlockRepository {
  private prismaOverride?: PrismaNdaRoomUnlockClient;

  constructor(prismaClient?: PrismaNdaRoomUnlockClient) {
    this.prismaOverride = prismaClient;
  }

  private async getClient(): Promise<PrismaNdaRoomUnlockClient> {
    if (this.prismaOverride) {
      return this.prismaOverride;
    }
    const { default: prisma } = await import("@/lib/prisma");
    return prisma as unknown as PrismaNdaRoomUnlockClient;
  }

  async findGateById(
    teamId: string,
    id: string,
  ): Promise<NdaRoomUnlockGateRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.ndaRoomUnlockGate.findFirst({
      where: { id, teamId, deletedAt: null },
    });
    return row ? mapGateRow(row) : null;
  }

  async findGateByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<NdaRoomUnlockGateRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.ndaRoomUnlockGate.findFirst({
      where: { teamId, idempotencyKey, deletedAt: null },
    });
    return row ? mapGateRow(row) : null;
  }

  async listGates(
    teamId: string,
    filters?: { dataroomId?: string; status?: GateStatus },
  ): Promise<NdaRoomUnlockGateRecord[]> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = { teamId, deletedAt: null };
    if (filters?.dataroomId) {
      where.dataroomId = filters.dataroomId;
    }
    if (filters?.status) {
      where.status = filters.status;
    }
    const rows = await prisma.ndaRoomUnlockGate.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapGateRow);
  }

  async createGate(
    input: CreateGateRepoInput,
  ): Promise<NdaRoomUnlockGateRecord> {
    const prisma = await this.getClient();
    const row = await prisma.ndaRoomUnlockGate.create({
      data: {
        teamId: input.teamId,
        dataroomId: input.dataroomId,
        ndaTemplateHash: input.ndaTemplateHash,
        requiredQuorum: input.requiredQuorum,
        signedCount: 0,
        status: "PENDING_QUORUM",
        complianceStandard: input.complianceStandard,
        signersJson: [],
        redlineFindingsJson: input.redlineFindings,
        aclGrantTokenHash: null,
        unlockedAt: null,
        idempotencyKey: input.idempotencyKey,
        version: 1,
        deletedAt: null,
      },
    });
    return mapGateRow(row);
  }

  async updateGateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateGateRepoInput,
  ): Promise<NdaRoomUnlockGateRecord | null> {
    const prisma = await this.getClient();
    const updateData: Record<string, unknown> = {
      version: expectedVersion + 1,
    };
    if (data.requiredQuorum !== undefined) {
      updateData.requiredQuorum = data.requiredQuorum;
    }
    if (data.signedCount !== undefined) {
      updateData.signedCount = data.signedCount;
    }
    if (data.status !== undefined) {
      updateData.status = data.status;
    }
    if (data.complianceStandard !== undefined) {
      updateData.complianceStandard = data.complianceStandard;
    }
    if (data.signers !== undefined) {
      updateData.signersJson = data.signers;
    }
    if (data.redlineFindings !== undefined) {
      updateData.redlineFindingsJson = data.redlineFindings;
    }
    if (data.aclGrantTokenHash !== undefined) {
      updateData.aclGrantTokenHash = data.aclGrantTokenHash;
    }
    if (data.unlockedAt !== undefined) {
      updateData.unlockedAt = data.unlockedAt;
    }

    const updated = await prisma.ndaRoomUnlockGate.updateMany({
      where: {
        id,
        teamId,
        version: expectedVersion,
        deletedAt: null,
      },
      data: updateData,
    });
    if (updated.count === 0) {
      return null;
    }
    return this.findGateById(teamId, id);
  }

  async deleteGateCascade(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getClient();
    await prisma.ndaRoomUnlockUsageEvent.deleteMany({
      where: { teamId, gateId: id },
    });
    const deleted = await prisma.ndaRoomUnlockGate.deleteMany({
      where: { teamId, id },
    });
    return deleted.count > 0;
  }

  async recordUsageEvent(
    input: CreateUsageEventRepoInput,
  ): Promise<NdaRoomUnlockUsageEventRecord> {
    const prisma = await this.getClient();
    const existing = await prisma.ndaRoomUnlockUsageEvent.findFirst({
      where: { teamId: input.teamId, idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      return mapUsageEventRow(existing);
    }
    const row = await prisma.ndaRoomUnlockUsageEvent.create({
      data: {
        teamId: input.teamId,
        gateId: input.gateId,
        actorId: input.actorId,
        eventType: input.eventType,
        units: input.units,
        idempotencyKey: input.idempotencyKey,
        eventHash: input.eventHash,
        metadataJson: input.metadata,
      },
    });
    return mapUsageEventRow(row);
  }

  async listUsageEvents(
    teamId: string,
    gateId?: string,
  ): Promise<NdaRoomUnlockUsageEventRecord[]> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = { teamId };
    if (gateId) {
      where.gateId = gateId;
    }
    const rows = await prisma.ndaRoomUnlockUsageEvent.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapUsageEventRow);
  }
}

/**
 * In-memory repository implementation for unit tests only.
 */
export class InMemoryNdaRoomUnlockRepository implements NdaRoomUnlockRepository {
  private readonly gates = new Map<string, NdaRoomUnlockGateRecord>();
  private readonly usageEvents = new Map<
    string,
    NdaRoomUnlockUsageEventRecord
  >();

  private cloneGate(record: NdaRoomUnlockGateRecord): NdaRoomUnlockGateRecord {
    return {
      ...record,
      signers: record.signers.map((s) => ({ ...s })),
      redlineFindings: record.redlineFindings.map((r) => ({ ...r })),
      unlockedAt: record.unlockedAt ? new Date(record.unlockedAt) : null,
      deletedAt: record.deletedAt ? new Date(record.deletedAt) : null,
      createdAt: new Date(record.createdAt),
      updatedAt: new Date(record.updatedAt),
    };
  }

  private cloneEvent(
    event: NdaRoomUnlockUsageEventRecord,
  ): NdaRoomUnlockUsageEventRecord {
    return {
      ...event,
      metadata: { ...event.metadata },
      createdAt: new Date(event.createdAt),
    };
  }

  async findGateById(
    teamId: string,
    id: string,
  ): Promise<NdaRoomUnlockGateRecord | null> {
    const record = this.gates.get(id);
    if (!record || record.teamId !== teamId || record.deletedAt !== null) {
      return null;
    }
    return this.cloneGate(record);
  }

  async findGateByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<NdaRoomUnlockGateRecord | null> {
    for (const record of this.gates.values()) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey &&
        record.deletedAt === null
      ) {
        return this.cloneGate(record);
      }
    }
    return null;
  }

  async listGates(
    teamId: string,
    filters?: { dataroomId?: string; status?: GateStatus },
  ): Promise<NdaRoomUnlockGateRecord[]> {
    const results: NdaRoomUnlockGateRecord[] = [];
    for (const record of this.gates.values()) {
      if (record.teamId !== teamId || record.deletedAt !== null) continue;
      if (filters?.dataroomId && record.dataroomId !== filters.dataroomId) {
        continue;
      }
      if (filters?.status && record.status !== filters.status) continue;
      results.push(this.cloneGate(record));
    }
    return results.sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    );
  }

  async createGate(
    input: CreateGateRepoInput,
  ): Promise<NdaRoomUnlockGateRecord> {
    const now = new Date();
    const record: NdaRoomUnlockGateRecord = {
      id: `nda_gate_${randomUUID()}`,
      teamId: input.teamId,
      dataroomId: input.dataroomId,
      ndaTemplateHash: input.ndaTemplateHash,
      requiredQuorum: input.requiredQuorum,
      signedCount: 0,
      status: "PENDING_QUORUM",
      complianceStandard: input.complianceStandard,
      signers: [],
      redlineFindings: input.redlineFindings.map((r) => ({ ...r })),
      aclGrantTokenHash: null,
      unlockedAt: null,
      idempotencyKey: input.idempotencyKey,
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.gates.set(record.id, record);
    return this.cloneGate(record);
  }

  async updateGateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateGateRepoInput,
  ): Promise<NdaRoomUnlockGateRecord | null> {
    const existing = this.gates.get(id);
    if (
      !existing ||
      existing.teamId !== teamId ||
      existing.deletedAt !== null ||
      existing.version !== expectedVersion
    ) {
      return null;
    }
    const next: NdaRoomUnlockGateRecord = {
      ...existing,
      requiredQuorum: data.requiredQuorum ?? existing.requiredQuorum,
      signedCount: data.signedCount ?? existing.signedCount,
      status: data.status ?? existing.status,
      complianceStandard:
        data.complianceStandard ?? existing.complianceStandard,
      signers: data.signers
        ? data.signers.map((s) => ({ ...s }))
        : existing.signers,
      redlineFindings: data.redlineFindings
        ? data.redlineFindings.map((r) => ({ ...r }))
        : existing.redlineFindings,
      aclGrantTokenHash:
        data.aclGrantTokenHash !== undefined
          ? data.aclGrantTokenHash
          : existing.aclGrantTokenHash,
      unlockedAt:
        data.unlockedAt !== undefined ? data.unlockedAt : existing.unlockedAt,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.gates.set(id, next);
    return this.cloneGate(next);
  }

  async deleteGateCascade(teamId: string, id: string): Promise<boolean> {
    const existing = this.gates.get(id);
    if (!existing || existing.teamId !== teamId) {
      return false;
    }
    this.gates.delete(id);
    for (const [eventId, event] of this.usageEvents.entries()) {
      if (event.teamId === teamId && event.gateId === id) {
        this.usageEvents.delete(eventId);
      }
    }
    return true;
  }

  async recordUsageEvent(
    input: CreateUsageEventRepoInput,
  ): Promise<NdaRoomUnlockUsageEventRecord> {
    for (const existing of this.usageEvents.values()) {
      if (
        existing.teamId === input.teamId &&
        existing.idempotencyKey === input.idempotencyKey
      ) {
        return this.cloneEvent(existing);
      }
    }
    const event: NdaRoomUnlockUsageEventRecord = {
      id: `nda_evt_${randomUUID()}`,
      teamId: input.teamId,
      gateId: input.gateId,
      actorId: input.actorId,
      eventType: input.eventType,
      units: input.units,
      idempotencyKey: input.idempotencyKey,
      eventHash: input.eventHash,
      metadata: { ...input.metadata },
      createdAt: new Date(),
    };
    this.usageEvents.set(event.id, event);
    return this.cloneEvent(event);
  }

  async listUsageEvents(
    teamId: string,
    gateId?: string,
  ): Promise<NdaRoomUnlockUsageEventRecord[]> {
    const results: NdaRoomUnlockUsageEventRecord[] = [];
    for (const event of this.usageEvents.values()) {
      if (event.teamId !== teamId) continue;
      if (gateId && event.gateId !== gateId) continue;
      results.push(this.cloneEvent(event));
    }
    return results.sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    );
  }
}
