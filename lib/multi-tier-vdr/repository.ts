import { randomUUID } from "node:crypto";
import {
  type VdrDeltaSnapshotRecord,
  type VdrJsonObject,
  type VdrRoomRecord,
  type VdrRoomStatus,
  type VdrTierLevel,
  type VdrVectorClock,
} from "./types";

export interface CreateVdrRoomRepoInput {
  teamId: string;
  idempotencyKey: string;
  name: string;
  tierLevel: VdrTierLevel;
  status: VdrRoomStatus;
  lamportClock: number;
  version: number;
  auditChecksum: string;
  payloadJson: VdrJsonObject;
  createdByUserId: string;
}

export interface UpdateVdrRoomRepoInput {
  teamId: string;
  roomId: string;
  expectedVersion: number;
  name: string;
  tierLevel: VdrTierLevel;
  status: VdrRoomStatus;
  lamportClock: number;
  nextVersion: number;
  auditChecksum: string;
  payloadJson: VdrJsonObject;
}

export interface AppendVdrDeltaRepoInput {
  teamId: string;
  roomId: string;
  lamportClock: number;
  vectorClockJson: VdrVectorClock;
  deltaJson: VdrJsonObject;
  compacted: boolean;
  auditChecksum: string;
}

export interface CompactVdrDeltasRepoInput {
  teamId: string;
  roomId: string;
  expectedVersion: number;
  nextLamportClock: number;
  nextVersion: number;
  roomAuditChecksum: string;
  mergedPayloadJson: VdrJsonObject;
  mergedVectorClockJson: VdrVectorClock;
  snapshotAuditChecksum: string;
  deltaIdsToCompact: string[];
}

export interface MultiTierVdrRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrRoomRecord | null>;
  createRoom(input: CreateVdrRoomRepoInput): Promise<VdrRoomRecord>;
  getRoom(teamId: string, roomId: string): Promise<VdrRoomRecord | null>;
  listRooms(
    teamId: string,
    filter?: { status?: VdrRoomStatus; tierLevel?: VdrTierLevel },
  ): Promise<VdrRoomRecord[]>;
  updateRoomWithVersionCheck(
    input: UpdateVdrRoomRepoInput,
  ): Promise<VdrRoomRecord | null>;
  appendDelta(input: AppendVdrDeltaRepoInput): Promise<VdrDeltaSnapshotRecord>;
  listDeltas(
    teamId: string,
    roomId: string,
    options?: { includeCompacted?: boolean },
  ): Promise<VdrDeltaSnapshotRecord[]>;
  compactDeltas(input: CompactVdrDeltasRepoInput): Promise<{
    room: VdrRoomRecord;
    compactedCount: number;
    snapshot: VdrDeltaSnapshotRecord;
  } | null>;
  deleteRoomCascade(
    teamId: string,
    roomId: string,
  ): Promise<{ deleted: boolean; purgedDeltaCount: number }>;
}

function asJsonObject(value: unknown): VdrJsonObject {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return { ...(value as VdrJsonObject) };
  }
  return {};
}

function asVectorClock(value: unknown): VdrVectorClock {
  const out: VdrVectorClock = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        out[k] = v;
      }
    }
  }
  return out;
}

function mapRoom(row: Record<string, unknown>): VdrRoomRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    idempotencyKey: String(row.idempotencyKey),
    name: String(row.name),
    tierLevel: String(row.tierLevel) as VdrTierLevel,
    status: String(row.status) as VdrRoomStatus,
    lamportClock: Number(row.lamportClock),
    version: Number(row.version),
    auditChecksum: String(row.auditChecksum),
    payloadJson: asJsonObject(row.payloadJson),
    createdByUserId: String(row.createdByUserId),
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt
        : new Date(String(row.createdAt)),
    updatedAt:
      row.updatedAt instanceof Date
        ? row.updatedAt
        : new Date(String(row.updatedAt)),
  };
}

function mapDelta(row: Record<string, unknown>): VdrDeltaSnapshotRecord {
  return {
    id: String(row.id),
    teamId: String(row.teamId),
    roomId: String(row.roomId),
    lamportClock: Number(row.lamportClock),
    vectorClockJson: asVectorClock(row.vectorClockJson),
    deltaJson: asJsonObject(row.deltaJson),
    compacted: Boolean(row.compacted),
    auditChecksum: String(row.auditChecksum),
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt
        : new Date(String(row.createdAt)),
  };
}

interface PrismaVdrClient {
  vdrTierRoom: {
    findUnique(
      args: Record<string, unknown>,
    ): Promise<Record<string, unknown> | null>;
    findFirst(
      args: Record<string, unknown>,
    ): Promise<Record<string, unknown> | null>;
    findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
    create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
    updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
    deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
  vdrTierDeltaSnapshot: {
    create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
    findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
    updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
    deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
  $transaction<T>(fn: (tx: PrismaVdrClient) => Promise<T>): Promise<T>;
}

export class PrismaMultiTierVdrRepository implements MultiTierVdrRepository {
  private async getClient(): Promise<PrismaVdrClient> {
    const mod = await import("@/lib/prisma");
    return mod.default as unknown as PrismaVdrClient;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrRoomRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.vdrTierRoom.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? mapRoom(row) : null;
  }

  async createRoom(input: CreateVdrRoomRepoInput): Promise<VdrRoomRecord> {
    const prisma = await this.getClient();
    const row = await prisma.vdrTierRoom.create({
      data: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        name: input.name,
        tierLevel: input.tierLevel,
        status: input.status,
        lamportClock: input.lamportClock,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
      },
    });
    return mapRoom(row);
  }

  async getRoom(teamId: string, roomId: string): Promise<VdrRoomRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.vdrTierRoom.findFirst({
      where: { id: roomId, teamId },
    });
    return row ? mapRoom(row) : null;
  }

  async listRooms(
    teamId: string,
    filter?: { status?: VdrRoomStatus; tierLevel?: VdrTierLevel },
  ): Promise<VdrRoomRecord[]> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = { teamId };
    if (filter?.status) {
      where.status = filter.status;
    }
    if (filter?.tierLevel) {
      where.tierLevel = filter.tierLevel;
    }
    const rows = await prisma.vdrTierRoom.findMany({
      where,
      orderBy: [{ createdAt: "desc" }],
    });
    return rows.map(mapRoom);
  }

  async updateRoomWithVersionCheck(
    input: UpdateVdrRoomRepoInput,
  ): Promise<VdrRoomRecord | null> {
    const prisma = await this.getClient();
    const result = await prisma.vdrTierRoom.updateMany({
      where: {
        id: input.roomId,
        teamId: input.teamId,
        version: input.expectedVersion,
      },
      data: {
        name: input.name,
        tierLevel: input.tierLevel,
        status: input.status,
        lamportClock: input.lamportClock,
        version: input.nextVersion,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.getRoom(input.teamId, input.roomId);
  }

  async appendDelta(
    input: AppendVdrDeltaRepoInput,
  ): Promise<VdrDeltaSnapshotRecord> {
    const prisma = await this.getClient();
    const row = await prisma.vdrTierDeltaSnapshot.create({
      data: {
        teamId: input.teamId,
        roomId: input.roomId,
        lamportClock: input.lamportClock,
        vectorClockJson: input.vectorClockJson,
        deltaJson: input.deltaJson,
        compacted: input.compacted,
        auditChecksum: input.auditChecksum,
      },
    });
    return mapDelta(row);
  }

  async listDeltas(
    teamId: string,
    roomId: string,
    options?: { includeCompacted?: boolean },
  ): Promise<VdrDeltaSnapshotRecord[]> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = { teamId, roomId };
    if (!options?.includeCompacted) {
      where.compacted = false;
    }
    const rows = await prisma.vdrTierDeltaSnapshot.findMany({
      where,
      orderBy: [{ lamportClock: "asc" }, { id: "asc" }],
    });
    return rows.map(mapDelta);
  }

  async compactDeltas(input: CompactVdrDeltasRepoInput): Promise<{
    room: VdrRoomRecord;
    compactedCount: number;
    snapshot: VdrDeltaSnapshotRecord;
  } | null> {
    const prisma = await this.getClient();
    return prisma.$transaction(async (tx) => {
      const updated = await tx.vdrTierRoom.updateMany({
        where: {
          id: input.roomId,
          teamId: input.teamId,
          version: input.expectedVersion,
        },
        data: {
          lamportClock: input.nextLamportClock,
          version: input.nextVersion,
          auditChecksum: input.roomAuditChecksum,
          payloadJson: input.mergedPayloadJson,
        },
      });
      if (updated.count === 0) {
        return null;
      }

      let compactedCount = 0;
      if (input.deltaIdsToCompact.length > 0) {
        const markResult = await tx.vdrTierDeltaSnapshot.updateMany({
          where: {
            teamId: input.teamId,
            roomId: input.roomId,
            id: { in: input.deltaIdsToCompact },
            compacted: false,
          },
          data: { compacted: true },
        });
        compactedCount = markResult.count;
      }

      const snapshotRow = await tx.vdrTierDeltaSnapshot.create({
        data: {
          teamId: input.teamId,
          roomId: input.roomId,
          lamportClock: input.nextLamportClock,
          vectorClockJson: input.mergedVectorClockJson,
          deltaJson: input.mergedPayloadJson,
          compacted: false,
          auditChecksum: input.snapshotAuditChecksum,
        },
      });

      const roomRow = await tx.vdrTierRoom.findFirst({
        where: { id: input.roomId, teamId: input.teamId },
      });
      if (!roomRow) {
        return null;
      }

      return {
        room: mapRoom(roomRow),
        compactedCount,
        snapshot: mapDelta(snapshotRow),
      };
    });
  }

  async deleteRoomCascade(
    teamId: string,
    roomId: string,
  ): Promise<{ deleted: boolean; purgedDeltaCount: number }> {
    const prisma = await this.getClient();
    return prisma.$transaction(async (tx) => {
      const existing = await tx.vdrTierRoom.findFirst({
        where: { id: roomId, teamId },
      });
      if (!existing) {
        return { deleted: false, purgedDeltaCount: 0 };
      }
      const deltaResult = await tx.vdrTierDeltaSnapshot.deleteMany({
        where: { teamId, roomId },
      });
      const roomResult = await tx.vdrTierRoom.deleteMany({
        where: { id: roomId, teamId },
      });
      return {
        deleted: roomResult.count > 0,
        purgedDeltaCount: deltaResult.count,
      };
    });
  }
}

export class InMemoryMultiTierVdrRepository implements MultiTierVdrRepository {
  private readonly rooms = new Map<string, VdrRoomRecord>();
  private readonly deltas = new Map<string, VdrDeltaSnapshotRecord[]>();

  private cloneRoom(room: VdrRoomRecord): VdrRoomRecord {
    return {
      ...room,
      payloadJson: structuredClone(room.payloadJson),
      createdAt: new Date(room.createdAt.getTime()),
      updatedAt: new Date(room.updatedAt.getTime()),
    };
  }

  private cloneDelta(delta: VdrDeltaSnapshotRecord): VdrDeltaSnapshotRecord {
    return {
      ...delta,
      vectorClockJson: { ...delta.vectorClockJson },
      deltaJson: structuredClone(delta.deltaJson),
      createdAt: new Date(delta.createdAt.getTime()),
    };
  }

  public unsafeMutateRoomForTest(
    roomId: string,
    mutator: (room: VdrRoomRecord) => void,
  ): void {
    const room = this.rooms.get(roomId);
    if (room) {
      mutator(room);
    }
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrRoomRecord | null> {
    for (const room of this.rooms.values()) {
      if (room.teamId === teamId && room.idempotencyKey === idempotencyKey) {
        return this.cloneRoom(room);
      }
    }
    return null;
  }

  async createRoom(input: CreateVdrRoomRepoInput): Promise<VdrRoomRecord> {
    const now = new Date();
    const record: VdrRoomRecord = {
      id: `vdr_${randomUUID()}`,
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      name: input.name,
      tierLevel: input.tierLevel,
      status: input.status,
      lamportClock: input.lamportClock,
      version: input.version,
      auditChecksum: input.auditChecksum,
      payloadJson: structuredClone(input.payloadJson),
      createdByUserId: input.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rooms.set(record.id, record);
    this.deltas.set(record.id, []);
    return this.cloneRoom(record);
  }

  async getRoom(teamId: string, roomId: string): Promise<VdrRoomRecord | null> {
    const room = this.rooms.get(roomId);
    if (!room || room.teamId !== teamId) {
      return null;
    }
    return this.cloneRoom(room);
  }

  async listRooms(
    teamId: string,
    filter?: { status?: VdrRoomStatus; tierLevel?: VdrTierLevel },
  ): Promise<VdrRoomRecord[]> {
    const matched: VdrRoomRecord[] = [];
    for (const room of this.rooms.values()) {
      if (room.teamId !== teamId) continue;
      if (filter?.status && room.status !== filter.status) continue;
      if (filter?.tierLevel && room.tierLevel !== filter.tierLevel) continue;
      matched.push(this.cloneRoom(room));
    }
    matched.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return matched;
  }

  async updateRoomWithVersionCheck(
    input: UpdateVdrRoomRepoInput,
  ): Promise<VdrRoomRecord | null> {
    const existing = this.rooms.get(input.roomId);
    if (
      !existing ||
      existing.teamId !== input.teamId ||
      existing.version !== input.expectedVersion
    ) {
      return null;
    }
    const updated: VdrRoomRecord = {
      ...existing,
      name: input.name,
      tierLevel: input.tierLevel,
      status: input.status,
      lamportClock: input.lamportClock,
      version: input.nextVersion,
      auditChecksum: input.auditChecksum,
      payloadJson: structuredClone(input.payloadJson),
      updatedAt: new Date(),
    };
    this.rooms.set(updated.id, updated);
    return this.cloneRoom(updated);
  }

  async appendDelta(
    input: AppendVdrDeltaRepoInput,
  ): Promise<VdrDeltaSnapshotRecord> {
    const record: VdrDeltaSnapshotRecord = {
      id: `vdrd_${randomUUID()}`,
      teamId: input.teamId,
      roomId: input.roomId,
      lamportClock: input.lamportClock,
      vectorClockJson: { ...input.vectorClockJson },
      deltaJson: structuredClone(input.deltaJson),
      compacted: input.compacted,
      auditChecksum: input.auditChecksum,
      createdAt: new Date(),
    };
    const list = this.deltas.get(input.roomId) ?? [];
    list.push(record);
    this.deltas.set(input.roomId, list);
    return this.cloneDelta(record);
  }

  async listDeltas(
    teamId: string,
    roomId: string,
    options?: { includeCompacted?: boolean },
  ): Promise<VdrDeltaSnapshotRecord[]> {
    const list = this.deltas.get(roomId) ?? [];
    return list
      .filter((d) => {
        if (d.teamId !== teamId) return false;
        if (!options?.includeCompacted && d.compacted) return false;
        return true;
      })
      .sort((a, b) => {
        if (a.lamportClock !== b.lamportClock) {
          return a.lamportClock - b.lamportClock;
        }
        return a.id.localeCompare(b.id);
      })
      .map((d) => this.cloneDelta(d));
  }

  async compactDeltas(input: CompactVdrDeltasRepoInput): Promise<{
    room: VdrRoomRecord;
    compactedCount: number;
    snapshot: VdrDeltaSnapshotRecord;
  } | null> {
    const existing = this.rooms.get(input.roomId);
    if (
      !existing ||
      existing.teamId !== input.teamId ||
      existing.version !== input.expectedVersion
    ) {
      return null;
    }

    const updatedRoom: VdrRoomRecord = {
      ...existing,
      lamportClock: input.nextLamportClock,
      version: input.nextVersion,
      auditChecksum: input.roomAuditChecksum,
      payloadJson: structuredClone(input.mergedPayloadJson),
      updatedAt: new Date(),
    };
    this.rooms.set(updatedRoom.id, updatedRoom);

    const idSet = new Set(input.deltaIdsToCompact);
    const list = this.deltas.get(input.roomId) ?? [];
    let compactedCount = 0;
    for (const delta of list) {
      if (
        delta.teamId === input.teamId &&
        idSet.has(delta.id) &&
        !delta.compacted
      ) {
        delta.compacted = true;
        compactedCount += 1;
      }
    }

    const snapshot: VdrDeltaSnapshotRecord = {
      id: `vdrd_${randomUUID()}`,
      teamId: input.teamId,
      roomId: input.roomId,
      lamportClock: input.nextLamportClock,
      vectorClockJson: { ...input.mergedVectorClockJson },
      deltaJson: structuredClone(input.mergedPayloadJson),
      compacted: false,
      auditChecksum: input.snapshotAuditChecksum,
      createdAt: new Date(),
    };
    list.push(snapshot);
    this.deltas.set(input.roomId, list);

    return {
      room: this.cloneRoom(updatedRoom),
      compactedCount,
      snapshot: this.cloneDelta(snapshot),
    };
  }

  async deleteRoomCascade(
    teamId: string,
    roomId: string,
  ): Promise<{ deleted: boolean; purgedDeltaCount: number }> {
    const existing = this.rooms.get(roomId);
    if (!existing || existing.teamId !== teamId) {
      return { deleted: false, purgedDeltaCount: 0 };
    }
    const existingDeltas = this.deltas.get(roomId) ?? [];
    const purgedDeltaCount = existingDeltas.filter(
      (d) => d.teamId === teamId,
    ).length;
    this.rooms.delete(roomId);
    this.deltas.delete(roomId);
    return { deleted: true, purgedDeltaCount };
  }
}
