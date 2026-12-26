import type { Prisma, VdrTierDeltaSnapshot, VdrTierRoom } from "@prisma/client";
import { randomUUID } from "node:crypto";

import type { Workspace } from "@/lib/workspace-operations/endpoint";
import { OperationError } from "@/lib/workspace-operations/endpoint";

import { clearance } from "./access";
import {
  type VdrDeltaSnapshotRecord,
  type VdrJsonObject,
  type VdrRoomRecord,
  type VdrRoomStatus,
  type VdrTierLevel,
  type VdrVectorClock,
} from "./types";

export interface CreateVdrRoomRepoInput {
  dataroomId: string;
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

function room(row: VdrTierRoom): VdrRoomRecord {
  if (!row.dataroomId) throw new OperationError(409, "UNBOUND_ROOM");
  return {
    ...row,
    dataroomId: row.dataroomId,
    payloadJson: row.payloadJson as VdrJsonObject,
  };
}

function delta(row: VdrTierDeltaSnapshot): VdrDeltaSnapshotRecord {
  return {
    ...row,
    deltaJson: row.deltaJson as VdrJsonObject,
    vectorClockJson: row.vectorClockJson as VdrVectorClock,
  };
}

// The caller owns one workspace transaction. Never fetch a second client here.
export class PrismaMultiTierVdrRepository implements MultiTierVdrRepository {
  private readonly tx: Prisma.TransactionClient;
  constructor(private readonly ctx: Workspace) {
    this.tx = ctx.tx;
  }

  private scope(teamId: string): Prisma.VdrTierRoomWhereInput {
    const { role } = this.ctx;
    if (teamId !== this.ctx.teamId)
      throw new OperationError(403, "TEAM_MISMATCH");
    return {
      teamId,
      dataroom: { is: { teamId, isFrozen: false } },
      tierLevel: { in: clearance(role) },
      ...(role === "ADMIN" ? {} : { status: { not: "ARCHIVED" } }),
    };
  }

  async findByIdempotencyKey(teamId: string, idempotencyKey: string) {
    const row = await this.tx.vdrTierRoom.findFirst({
      where: { ...this.scope(teamId), idempotencyKey },
    });
    return row ? room(row) : null;
  }

  async createRoom(data: CreateVdrRoomRepoInput) {
    return room(
      await this.tx.vdrTierRoom.create({
        data: {
          ...data,
          payloadJson: data.payloadJson as Prisma.InputJsonObject,
        },
      }),
    );
  }

  async getRoom(teamId: string, id: string) {
    const row = await this.tx.vdrTierRoom.findFirst({
      where: { ...this.scope(teamId), id },
    });
    return row ? room(row) : null;
  }

  async listRooms(
    teamId: string,
    filter: { status?: VdrRoomStatus; tierLevel?: VdrTierLevel } = {},
  ) {
    const rows = await this.tx.vdrTierRoom.findMany({
      where: { AND: [this.scope(teamId), filter] },
      take: 100,
      orderBy: { id: "asc" },
    });
    return rows.map(room);
  }

  async updateRoomWithVersionCheck(p: UpdateVdrRoomRepoInput) {
    const {
      roomId,
      expectedVersion,
      teamId,
      nextVersion,
      payloadJson,
      ...values
    } = p;
    return room(
      await this.tx.vdrTierRoom.update({
        where: { ...this.scope(teamId), id: roomId, version: expectedVersion },
        data: {
          ...values,
          version: nextVersion,
          payloadJson: payloadJson as Prisma.InputJsonObject,
        },
      }),
    );
  }

  async appendDelta(data: AppendVdrDeltaRepoInput) {
    return delta(
      await this.tx.vdrTierDeltaSnapshot.create({
        data: { ...data, deltaJson: data.deltaJson as Prisma.InputJsonObject },
      }),
    );
  }

  async listDeltas(
    teamId: string,
    roomId: string,
    options?: { includeCompacted?: boolean },
  ) {
    // Read the newest bounded window, then restore causal order. A compacted
    // window starts with a full snapshot. Older clients can refetch the head.
    const rows = await this.tx.vdrTierDeltaSnapshot.findMany({
      where: {
        teamId,
        roomId,
        room: this.scope(teamId),
        ...(options?.includeCompacted ? {} : { compacted: false }),
      },
      orderBy: { lamportClock: "desc" },
      take: 129,
    });
    return rows.reverse().map(delta);
  }

  async compactDeltas(p: CompactVdrDeltasRepoInput) {
    const { roomId, teamId } = p;
    const updated = await this.tx.vdrTierRoom.update({
      where: { ...this.scope(teamId), id: roomId, version: p.expectedVersion },
      data: {
        version: p.nextVersion,
        lamportClock: p.nextLamportClock,
        auditChecksum: p.roomAuditChecksum,
        payloadJson: p.mergedPayloadJson as Prisma.InputJsonObject,
      },
    });
    const { count } = await this.tx.vdrTierDeltaSnapshot.updateMany({
      where: {
        teamId,
        roomId,
        id: { in: p.deltaIdsToCompact },
        compacted: false,
        lamportClock: { lt: p.nextLamportClock },
      },
      data: { compacted: true },
    });
    if (count !== p.deltaIdsToCompact.length)
      throw new OperationError(409, "HISTORY_CHANGED");
    const snapshot = await this.appendDelta({
      teamId,
      roomId,
      lamportClock: p.nextLamportClock,
      vectorClockJson: p.mergedVectorClockJson,
      deltaJson: p.mergedPayloadJson,
      compacted: false,
      auditChecksum: p.snapshotAuditChecksum,
    });
    return { room: room(updated), compactedCount: count, snapshot };
  }

  async deleteRoomCascade(teamId: string, roomId: string) {
    const row = await this.tx.vdrTierRoom.delete({
      where: { ...this.scope(teamId), id: roomId },
      select: { _count: { select: { deltas: true } } },
    });
    return { deleted: true, purgedDeltaCount: row._count.deltas };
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
      dataroomId: input.dataroomId,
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
