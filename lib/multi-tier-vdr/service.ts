import { randomUUID } from "node:crypto";

import { resolveSigningSecret } from "../api/v2/docusend-env";
import { computeVdrChecksum, verifyVdrChecksum } from "./crypto";
import { type MultiTierVdrRepository } from "./repository";
import {
  type AppendVdrDeltaInput,
  type AppendVdrDeltaResult,
  type CompactVdrDeltasInput,
  type CompactVdrDeltasResult,
  type CreateVdrRoomInput,
  type CreateVdrRoomResult,
  type DegradedFallbackEnvelope,
  type DeleteVdrRoomInput,
  type DeleteVdrRoomResult,
  type ListVdrRoomsInput,
  type UpdateVdrRoomInput,
  VALID_VDR_ROOM_STATUSES,
  VALID_VDR_TIER_LEVELS,
  type VdrDeltaSnapshotRecord,
  VdrError,
  type VdrJsonObject,
  type VdrRoomRecord,
  type VdrRoomStatus,
  type VdrTierLevel,
  type VdrVectorClock,
} from "./types";

export interface MultiTierVdrServiceOptions {
  repository: MultiTierVdrRepository;
  auditSecret?: string;
}

function buildRoomChecksumPayload(fields: {
  dataroomId: string;
  teamId: string;
  idempotencyKey: string;
  name: string;
  tierLevel: VdrTierLevel;
  status: VdrRoomStatus;
  lamportClock: number;
  version: number;
  payloadJson: VdrJsonObject;
  createdByUserId: string;
}): Record<string, unknown> {
  return {
    dataroomId: fields.dataroomId,
    teamId: fields.teamId,
    idempotencyKey: fields.idempotencyKey,
    name: fields.name,
    tierLevel: fields.tierLevel,
    status: fields.status,
    lamportClock: fields.lamportClock,
    version: fields.version,
    payloadJson: fields.payloadJson,
    createdByUserId: fields.createdByUserId,
  };
}

function buildDeltaChecksumPayload(fields: {
  teamId: string;
  roomId: string;
  lamportClock: number;
  vectorClockJson: VdrVectorClock;
  deltaJson: VdrJsonObject;
}): Record<string, unknown> {
  return {
    teamId: fields.teamId,
    roomId: fields.roomId,
    lamportClock: fields.lamportClock,
    vectorClockJson: fields.vectorClockJson,
    deltaJson: fields.deltaJson,
  };
}

function mergeVectorClocks(
  base: VdrVectorClock,
  incoming?: VdrVectorClock,
  incrementNodeId?: string,
): VdrVectorClock {
  const merged: VdrVectorClock = { ...base };
  if (incoming) {
    for (const [nodeId, clock] of Object.entries(incoming)) {
      if (typeof clock === "number" && Number.isFinite(clock) && clock >= 0) {
        merged[nodeId] = Math.max(merged[nodeId] ?? 0, Math.floor(clock));
      }
    }
  }
  if (incrementNodeId) {
    merged[incrementNodeId] = (merged[incrementNodeId] ?? 0) + 1;
  }
  if (
    Object.keys(merged).length > 128 ||
    Object.values(merged).some((n) => n > 2_000_000_000)
  )
    throw new VdrError(409, "CLOCK_LIMIT", "Vector limit reached.");
  return merged;
}

function mergePayloadObjects(
  base: VdrJsonObject,
  delta: VdrJsonObject,
): VdrJsonObject {
  const next: VdrJsonObject = structuredClone(base);
  for (const key of Object.keys(delta).sort()) {
    if (["constructor", "prototype", "__proto__"].includes(key))
      throw new VdrError(400, "INVALID_INPUT", "Invalid field.");
    const incomingVal = delta[key];
    const currentVal = next[key];
    if (
      incomingVal !== null &&
      typeof incomingVal === "object" &&
      !Array.isArray(incomingVal) &&
      currentVal !== null &&
      typeof currentVal === "object" &&
      !Array.isArray(currentVal)
    ) {
      next[key] = mergePayloadObjects(
        currentVal as VdrJsonObject,
        incomingVal as VdrJsonObject,
      );
    } else {
      next[key] = structuredClone(incomingVal);
    }
  }
  if (Buffer.byteLength(JSON.stringify(next)) > 16_384)
    throw new VdrError(413, "SNAPSHOT_TOO_LARGE", "Snapshot too large.");
  return next;
}

function assertNonEmpty(value: string, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new VdrError(400, "INVALID_INPUT", `${fieldName} is required.`);
  }
  return value.trim();
}

function assertTierLevel(tierLevel: string): VdrTierLevel {
  if (!VALID_VDR_TIER_LEVELS.includes(tierLevel as VdrTierLevel)) {
    throw new VdrError(
      400,
      "INVALID_TIER_LEVEL",
      `Invalid tierLevel "${tierLevel}". Must be TIER_1, TIER_2, or TIER_3.`,
    );
  }
  return tierLevel as VdrTierLevel;
}

function assertRoomStatus(status: string): VdrRoomStatus {
  if (!VALID_VDR_ROOM_STATUSES.includes(status as VdrRoomStatus)) {
    throw new VdrError(
      400,
      "INVALID_ROOM_STATUS",
      `Invalid status "${status}". Must be ACTIVE, FROZEN, or ARCHIVED.`,
    );
  }
  return status as VdrRoomStatus;
}

export class MultiTierVdrService {
  private readonly repository: MultiTierVdrRepository;
  private readonly auditSecret: string;
  private readonly degradedTenants = new Set<string>();

  constructor(options: MultiTierVdrServiceOptions) {
    this.repository = options.repository;
    this.auditSecret =
      options.auditSecret ?? resolveSigningSecret(["VDR_AUDIT_HMAC_SECRET"]);
  }

  public setTenantDegradedMode(teamId: string, degraded: boolean): void {
    const normalized = assertNonEmpty(teamId, "teamId");
    if (degraded) {
      this.degradedTenants.add(normalized);
    } else {
      this.degradedTenants.delete(normalized);
    }
  }

  public isTenantDegraded(teamId: string): boolean {
    return this.degradedTenants.has(teamId.trim());
  }

  public buildDegradedFallback(
    teamId: string,
    operation: string,
    correlationId?: string,
  ): DegradedFallbackEnvelope {
    return {
      code: "OWN03_PROVIDER_UNAVAILABLE",
      retryable: true,
      degraded_fallback_used: true,
      correlation_id: correlationId ?? `vdr-deg-${randomUUID()}`,
      teamId,
      operation,
      message: `Multi-tier VDR service is operating in tenant-scoped degraded mode for operation "${operation}".`,
    };
  }

  private assertTenantOperational(teamId: string, operation: string): void {
    if (this.degradedTenants.has(teamId)) {
      const envelope = this.buildDegradedFallback(teamId, operation);
      throw new VdrError(
        503,
        "OWN03_PROVIDER_UNAVAILABLE",
        envelope.message,
        envelope,
      );
    }
  }

  public verifyRoomIntegrity(room: VdrRoomRecord): boolean {
    return verifyVdrChecksum(
      buildRoomChecksumPayload(room),
      room.auditChecksum,
      this.auditSecret,
    );
  }

  public verifyDeltaIntegrity(delta: VdrDeltaSnapshotRecord): boolean {
    return verifyVdrChecksum(
      buildDeltaChecksumPayload(delta),
      delta.auditChecksum,
      this.auditSecret,
    );
  }

  private assertRoomIntegrity(room: VdrRoomRecord): void {
    if (!this.verifyRoomIntegrity(room)) {
      throw new VdrError(
        422,
        "AUDIT_CHECKSUM_MISMATCH",
        `Room ${room.id} failed HMAC-SHA256 audit checksum verification.`,
      );
    }
  }

  private assertDeltaIntegrity(delta: VdrDeltaSnapshotRecord): void {
    if (!this.verifyDeltaIntegrity(delta)) {
      throw new VdrError(
        422,
        "AUDIT_CHECKSUM_MISMATCH",
        `Delta snapshot ${delta.id} failed HMAC-SHA256 audit checksum verification.`,
      );
    }
  }

  public async createRoom(
    input: CreateVdrRoomInput,
  ): Promise<CreateVdrRoomResult> {
    const teamId = assertNonEmpty(input.teamId, "teamId");
    this.assertTenantOperational(teamId, "createRoom");

    const idempotencyKey = assertNonEmpty(
      input.idempotencyKey,
      "idempotencyKey",
    );
    const name = assertNonEmpty(input.name, "name");
    const tierLevel = assertTierLevel(input.tierLevel);
    const dataroomId = assertNonEmpty(input.dataroomId, "dataroomId");
    const createdByUserId = assertNonEmpty(
      input.createdByUserId,
      "createdByUserId",
    );
    const payloadJson: VdrJsonObject = input.payload
      ? structuredClone(input.payload)
      : {};

    const existing = await this.repository.findByIdempotencyKey(
      teamId,
      idempotencyKey,
    );
    if (existing) {
      this.assertRoomIntegrity(existing);
      if (
        existing.createdByUserId !== createdByUserId ||
        existing.dataroomId !== dataroomId ||
        existing.name !== name ||
        existing.tierLevel !== tierLevel ||
        computeVdrChecksum(existing.payloadJson, this.auditSecret) !==
          computeVdrChecksum(payloadJson, this.auditSecret)
      )
        throw new VdrError(
          409,
          "KEY_REUSED",
          "Use a new key for different content.",
        );
      return {
        room: existing,
        idempotentReplay: true,
        checksumVerified: true,
      };
    }

    const lamportClock = 1;
    const version = 1;
    const status: VdrRoomStatus = "ACTIVE";
    const auditChecksum = computeVdrChecksum(
      buildRoomChecksumPayload({
        dataroomId,
        teamId,
        idempotencyKey,
        name,
        tierLevel,
        status,
        lamportClock,
        version,
        payloadJson,
        createdByUserId,
      }),
      this.auditSecret,
    );

    const created = await this.repository.createRoom({
      dataroomId,
      teamId,
      idempotencyKey,
      name,
      tierLevel,
      status,
      lamportClock,
      version,
      auditChecksum,
      payloadJson,
      createdByUserId,
    });

    const nodeId = input.actorNodeId?.trim() || createdByUserId;
    const initialVectorClock: VdrVectorClock = { [nodeId]: 1 };
    const deltaChecksum = computeVdrChecksum(
      buildDeltaChecksumPayload({
        teamId,
        roomId: created.id,
        lamportClock,
        vectorClockJson: initialVectorClock,
        deltaJson: payloadJson,
      }),
      this.auditSecret,
    );

    await this.repository.appendDelta({
      teamId,
      roomId: created.id,
      lamportClock,
      vectorClockJson: initialVectorClock,
      deltaJson: payloadJson,
      compacted: false,
      auditChecksum: deltaChecksum,
    });

    return {
      room: created,
      idempotentReplay: false,
      checksumVerified: true,
    };
  }

  public async getRoom(teamId: string, roomId: string): Promise<VdrRoomRecord> {
    const normalizedTeamId = assertNonEmpty(teamId, "teamId");
    const normalizedRoomId = assertNonEmpty(roomId, "roomId");
    this.assertTenantOperational(normalizedTeamId, "getRoom");

    const room = await this.repository.getRoom(
      normalizedTeamId,
      normalizedRoomId,
    );
    if (!room) {
      throw new VdrError(
        404,
        "ROOM_NOT_FOUND",
        `VDR room "${normalizedRoomId}" not found for team.`,
      );
    }
    this.assertRoomIntegrity(room);
    return room;
  }

  public async listRooms(input: ListVdrRoomsInput): Promise<VdrRoomRecord[]> {
    const teamId = assertNonEmpty(input.teamId, "teamId");
    this.assertTenantOperational(teamId, "listRooms");

    const filter: { status?: VdrRoomStatus; tierLevel?: VdrTierLevel } = {};
    if (input.status !== undefined) {
      filter.status = assertRoomStatus(input.status);
    }
    if (input.tierLevel !== undefined) {
      filter.tierLevel = assertTierLevel(input.tierLevel);
    }

    const rooms = await this.repository.listRooms(teamId, filter);
    for (const room of rooms) {
      this.assertRoomIntegrity(room);
    }
    return rooms;
  }

  public async updateRoom(input: UpdateVdrRoomInput): Promise<VdrRoomRecord> {
    const teamId = assertNonEmpty(input.teamId, "teamId");
    const roomId = assertNonEmpty(input.roomId, "roomId");
    const actorUserId = assertNonEmpty(input.actorUserId, "actorUserId");
    this.assertTenantOperational(teamId, "updateRoom");

    if (
      typeof input.expectedVersion !== "number" ||
      !Number.isInteger(input.expectedVersion) ||
      input.expectedVersion < 1
    ) {
      throw new VdrError(
        400,
        "INVALID_EXPECTED_VERSION",
        "expectedVersion must be a positive integer.",
      );
    }

    const existing = await this.repository.getRoom(teamId, roomId);
    if (!existing) {
      throw new VdrError(
        404,
        "ROOM_NOT_FOUND",
        `VDR room "${roomId}" not found for team.`,
      );
    }
    this.assertRoomIntegrity(existing);

    if (existing.version !== input.expectedVersion) {
      throw new VdrError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict on room "${roomId}": expected version ${input.expectedVersion}, actual version ${existing.version}.`,
      );
    }

    const nextName =
      input.name !== undefined
        ? assertNonEmpty(input.name, "name")
        : existing.name;
    const nextTierLevel =
      input.tierLevel !== undefined
        ? assertTierLevel(input.tierLevel)
        : existing.tierLevel;
    const nextStatus =
      input.status !== undefined
        ? assertRoomStatus(input.status)
        : existing.status;
    const nextPayloadJson =
      input.payload !== undefined
        ? mergePayloadObjects(existing.payloadJson, input.payload)
        : existing.payloadJson;

    const nextLamportClock = existing.lamportClock + 1;
    const nextVersion = existing.version + 1;
    const nextChecksum = computeVdrChecksum(
      buildRoomChecksumPayload({
        dataroomId: existing.dataroomId,
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        name: nextName,
        tierLevel: nextTierLevel,
        status: nextStatus,
        lamportClock: nextLamportClock,
        version: nextVersion,
        payloadJson: nextPayloadJson,
        createdByUserId: existing.createdByUserId,
      }),
      this.auditSecret,
    );

    const existingDeltas = await this.repository.listDeltas(teamId, roomId, {
      includeCompacted: false,
    });
    if (existingDeltas.length >= 128)
      throw new VdrError(
        409,
        "COMPACTION_REQUIRED",
        "Compact room history before writing.",
      );
    for (const entry of existingDeltas) this.assertDeltaIntegrity(entry);
    const latestVectorClock =
      existingDeltas.length > 0
        ? existingDeltas[existingDeltas.length - 1].vectorClockJson
        : {};
    const nodeId = input.actorNodeId?.trim() || actorUserId;
    const nextVectorClock = mergeVectorClocks(
      latestVectorClock,
      undefined,
      nodeId,
    );
    const deltaPayload: VdrJsonObject = input.payload
      ? structuredClone(input.payload)
      : {
          name: nextName,
          tierLevel: nextTierLevel,
          status: nextStatus,
        };
    const deltaChecksum = computeVdrChecksum(
      buildDeltaChecksumPayload({
        teamId,
        roomId,
        lamportClock: nextLamportClock,
        vectorClockJson: nextVectorClock,
        deltaJson: deltaPayload,
      }),
      this.auditSecret,
    );

    const updated = await this.repository.updateRoomWithVersionCheck({
      teamId,
      roomId,
      expectedVersion: input.expectedVersion,
      name: nextName,
      tierLevel: nextTierLevel,
      status: nextStatus,
      lamportClock: nextLamportClock,
      nextVersion,
      auditChecksum: nextChecksum,
      payloadJson: nextPayloadJson,
    });

    if (!updated) {
      throw new VdrError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict while updating room "${roomId}" at version ${input.expectedVersion}.`,
      );
    }

    await this.repository.appendDelta({
      teamId,
      roomId,
      lamportClock: nextLamportClock,
      vectorClockJson: nextVectorClock,
      deltaJson: deltaPayload,
      compacted: false,
      auditChecksum: deltaChecksum,
    });

    return updated;
  }

  public async appendDelta(
    input: AppendVdrDeltaInput,
  ): Promise<AppendVdrDeltaResult> {
    const teamId = assertNonEmpty(input.teamId, "teamId");
    const roomId = assertNonEmpty(input.roomId, "roomId");
    const actorNodeId = assertNonEmpty(input.actorNodeId, "actorNodeId");
    this.assertTenantOperational(teamId, "appendDelta");

    const existing = await this.repository.getRoom(teamId, roomId);
    if (!existing) {
      throw new VdrError(
        404,
        "ROOM_NOT_FOUND",
        `VDR room "${roomId}" not found for team.`,
      );
    }
    this.assertRoomIntegrity(existing);

    const expectedVersion = input.expectedVersion ?? existing.version;
    if (existing.version !== expectedVersion) {
      throw new VdrError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict on room "${roomId}": expected version ${expectedVersion}, actual version ${existing.version}.`,
      );
    }

    const existingDeltas = await this.repository.listDeltas(teamId, roomId, {
      includeCompacted: false,
    });
    if (existingDeltas.length >= 128)
      throw new VdrError(
        409,
        "COMPACTION_REQUIRED",
        "Compact room history before writing.",
      );
    let latestVectorClock: VdrVectorClock = {};
    for (const d of existingDeltas) {
      this.assertDeltaIntegrity(d);
      latestVectorClock = mergeVectorClocks(
        latestVectorClock,
        d.vectorClockJson,
      );
    }

    const incomingClock =
      typeof input.incomingLamportClock === "number" &&
      Number.isFinite(input.incomingLamportClock)
        ? Math.floor(input.incomingLamportClock)
        : 0;
    const nextLamportClock = Math.max(existing.lamportClock, incomingClock) + 1;
    const nextVectorClock = mergeVectorClocks(
      latestVectorClock,
      input.incomingVectorClock,
      actorNodeId,
    );

    const mergedPayload = mergePayloadObjects(
      existing.payloadJson,
      input.delta,
    );
    const nextVersion = existing.version + 1;
    const nextRoomChecksum = computeVdrChecksum(
      buildRoomChecksumPayload({
        dataroomId: existing.dataroomId,
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        name: existing.name,
        tierLevel: existing.tierLevel,
        status: existing.status,
        lamportClock: nextLamportClock,
        version: nextVersion,
        payloadJson: mergedPayload,
        createdByUserId: existing.createdByUserId,
      }),
      this.auditSecret,
    );

    const updatedRoom = await this.repository.updateRoomWithVersionCheck({
      teamId,
      roomId,
      expectedVersion,
      name: existing.name,
      tierLevel: existing.tierLevel,
      status: existing.status,
      lamportClock: nextLamportClock,
      nextVersion,
      auditChecksum: nextRoomChecksum,
      payloadJson: mergedPayload,
    });

    if (!updatedRoom) {
      throw new VdrError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict while appending delta to room "${roomId}".`,
      );
    }

    const deltaChecksum = computeVdrChecksum(
      buildDeltaChecksumPayload({
        teamId,
        roomId,
        lamportClock: nextLamportClock,
        vectorClockJson: nextVectorClock,
        deltaJson: input.delta,
      }),
      this.auditSecret,
    );

    const deltaRecord = await this.repository.appendDelta({
      teamId,
      roomId,
      lamportClock: nextLamportClock,
      vectorClockJson: nextVectorClock,
      deltaJson: input.delta,
      compacted: false,
      auditChecksum: deltaChecksum,
    });

    return {
      room: updatedRoom,
      delta: deltaRecord,
    };
  }

  public async listDeltas(
    teamId: string,
    roomId: string,
    options?: { includeCompacted?: boolean },
  ): Promise<VdrDeltaSnapshotRecord[]> {
    const normalizedTeamId = assertNonEmpty(teamId, "teamId");
    const normalizedRoomId = assertNonEmpty(roomId, "roomId");
    this.assertTenantOperational(normalizedTeamId, "listDeltas");

    const room = await this.repository.getRoom(
      normalizedTeamId,
      normalizedRoomId,
    );
    if (!room) {
      throw new VdrError(
        404,
        "ROOM_NOT_FOUND",
        `VDR room "${normalizedRoomId}" not found for team.`,
      );
    }
    this.assertRoomIntegrity(room);

    const deltas = await this.repository.listDeltas(
      normalizedTeamId,
      normalizedRoomId,
      options,
    );
    for (const delta of deltas) {
      this.assertDeltaIntegrity(delta);
    }
    return deltas;
  }

  public async compactDeltas(
    input: CompactVdrDeltasInput,
  ): Promise<CompactVdrDeltasResult> {
    const teamId = assertNonEmpty(input.teamId, "teamId");
    const roomId = assertNonEmpty(input.roomId, "roomId");
    this.assertTenantOperational(teamId, "compactDeltas");

    const existing = await this.repository.getRoom(teamId, roomId);
    if (!existing) {
      throw new VdrError(
        404,
        "ROOM_NOT_FOUND",
        `VDR room "${roomId}" not found for team.`,
      );
    }
    this.assertRoomIntegrity(existing);

    const uncompacted = await this.repository.listDeltas(teamId, roomId, {
      includeCompacted: false,
    });
    const mergedPayload: VdrJsonObject = structuredClone(existing.payloadJson);
    let mergedVectorClock: VdrVectorClock = {};
    let maxClock = existing.lamportClock;

    for (const delta of uncompacted) {
      this.assertDeltaIntegrity(delta);
      // The authenticated head already incorporates every committed delta.
      // Reapplying metadata deltas here used to leak status into user payloads.
      mergedVectorClock = mergeVectorClocks(
        mergedVectorClock,
        delta.vectorClockJson,
      );
      if (delta.lamportClock > maxClock) {
        maxClock = delta.lamportClock;
      }
    }

    const nextLamportClock = maxClock + 1;
    const nextVersion = existing.version + 1;
    const compactorNode = input.actorNodeId?.trim() || "compactor";
    mergedVectorClock = mergeVectorClocks(
      mergedVectorClock,
      undefined,
      compactorNode,
    );

    const roomAuditChecksum = computeVdrChecksum(
      buildRoomChecksumPayload({
        dataroomId: existing.dataroomId,
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        name: existing.name,
        tierLevel: existing.tierLevel,
        status: existing.status,
        lamportClock: nextLamportClock,
        version: nextVersion,
        payloadJson: mergedPayload,
        createdByUserId: existing.createdByUserId,
      }),
      this.auditSecret,
    );

    const snapshotAuditChecksum = computeVdrChecksum(
      buildDeltaChecksumPayload({
        teamId,
        roomId,
        lamportClock: nextLamportClock,
        vectorClockJson: mergedVectorClock,
        deltaJson: mergedPayload,
      }),
      this.auditSecret,
    );

    const compacted = await this.repository.compactDeltas({
      teamId,
      roomId,
      expectedVersion: existing.version,
      nextLamportClock,
      nextVersion,
      roomAuditChecksum,
      mergedPayloadJson: mergedPayload,
      mergedVectorClockJson: mergedVectorClock,
      snapshotAuditChecksum,
      deltaIdsToCompact: uncompacted.map((d) => d.id),
    });

    if (!compacted) {
      throw new VdrError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict while compacting deltas for room "${roomId}".`,
      );
    }

    return compacted;
  }

  public async deleteRoom(
    input: DeleteVdrRoomInput,
  ): Promise<DeleteVdrRoomResult> {
    const teamId = assertNonEmpty(input.teamId, "teamId");
    const roomId = assertNonEmpty(input.roomId, "roomId");
    this.assertTenantOperational(teamId, "deleteRoom");

    await this.getRoom(teamId, roomId);
    const result = await this.repository.deleteRoomCascade(teamId, roomId);
    if (!result.deleted) {
      throw new VdrError(
        404,
        "ROOM_NOT_FOUND",
        `VDR room "${roomId}" not found for team.`,
      );
    }

    return {
      deleted: true,
      roomId,
      purgedDeltaCount: result.purgedDeltaCount,
    };
  }
}
