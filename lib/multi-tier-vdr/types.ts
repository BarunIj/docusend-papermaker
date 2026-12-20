export type VdrTierLevel = "TIER_1" | "TIER_2" | "TIER_3";

export type VdrRoomStatus = "ACTIVE" | "FROZEN" | "ARCHIVED";

export type VdrVectorClock = Record<string, number>;

export type VdrJsonObject = Record<string, unknown>;

export const VALID_VDR_TIER_LEVELS: readonly VdrTierLevel[] = [
  "TIER_1",
  "TIER_2",
  "TIER_3",
];

export const VALID_VDR_ROOM_STATUSES: readonly VdrRoomStatus[] = [
  "ACTIVE",
  "FROZEN",
  "ARCHIVED",
];

export interface DegradedFallbackEnvelope {
  code: "OWN03_PROVIDER_UNAVAILABLE";
  retryable: true;
  degraded_fallback_used: true;
  correlation_id: string;
  teamId: string;
  operation: string;
  message: string;
}

export class VdrError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly degradedFallback?: DegradedFallbackEnvelope;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    degradedFallback?: DegradedFallbackEnvelope,
  ) {
    super(message);
    this.name = "VdrError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.degradedFallback = degradedFallback;
  }
}

export interface VdrRoomRecord {
  id: string;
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
  createdAt: Date;
  updatedAt: Date;
}

export interface VdrDeltaSnapshotRecord {
  id: string;
  teamId: string;
  roomId: string;
  lamportClock: number;
  vectorClockJson: VdrVectorClock;
  deltaJson: VdrJsonObject;
  compacted: boolean;
  auditChecksum: string;
  createdAt: Date;
}

export interface CreateVdrRoomInput {
  teamId: string;
  idempotencyKey: string;
  name: string;
  tierLevel: VdrTierLevel;
  payload?: VdrJsonObject;
  createdByUserId: string;
  actorNodeId?: string;
}

export interface CreateVdrRoomResult {
  room: VdrRoomRecord;
  idempotentReplay: boolean;
  checksumVerified: boolean;
}

export interface ListVdrRoomsInput {
  teamId: string;
  status?: VdrRoomStatus;
  tierLevel?: VdrTierLevel;
}

export interface UpdateVdrRoomInput {
  teamId: string;
  roomId: string;
  expectedVersion: number;
  name?: string;
  tierLevel?: VdrTierLevel;
  status?: VdrRoomStatus;
  payload?: VdrJsonObject;
  actorUserId: string;
  actorNodeId?: string;
}

export interface AppendVdrDeltaInput {
  teamId: string;
  roomId: string;
  expectedVersion?: number;
  actorNodeId: string;
  delta: VdrJsonObject;
  incomingLamportClock?: number;
  incomingVectorClock?: VdrVectorClock;
}

export interface AppendVdrDeltaResult {
  room: VdrRoomRecord;
  delta: VdrDeltaSnapshotRecord;
}

export interface CompactVdrDeltasInput {
  teamId: string;
  roomId: string;
  actorNodeId?: string;
}

export interface CompactVdrDeltasResult {
  room: VdrRoomRecord;
  compactedCount: number;
  snapshot: VdrDeltaSnapshotRecord;
}

export interface DeleteVdrRoomInput {
  teamId: string;
  roomId: string;
}

export interface DeleteVdrRoomResult {
  deleted: boolean;
  roomId: string;
  purgedDeltaCount: number;
}
