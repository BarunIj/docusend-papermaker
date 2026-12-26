import { OperationError } from "@/lib/workspace-operations/endpoint";

export type VdrTierLevel = "TIER_1" | "TIER_2" | "TIER_3";

export type VdrRoomStatus = "ACTIVE" | "FROZEN" | "ARCHIVED";

export type VdrVectorClock = Record<string, number>;

export type VdrJsonObject = Record<string, unknown>;

export const VALID_VDR_TIER_LEVELS = ["TIER_1", "TIER_2", "TIER_3"] as const;

export const VALID_VDR_ROOM_STATUSES = [
  "ACTIVE",
  "FROZEN",
  "ARCHIVED",
] as const;

export interface DegradedFallbackEnvelope {
  code: "OWN03_PROVIDER_UNAVAILABLE";
  retryable: true;
  degraded_fallback_used: true;
  correlation_id: string;
  teamId: string;
  operation: string;
  message: string;
}

export class VdrError extends OperationError {
  public readonly httpStatus: number;
  public readonly degradedFallback?: DegradedFallbackEnvelope;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    degradedFallback?: DegradedFallbackEnvelope,
  ) {
    super(httpStatus, code);
    this.message = message;
    this.name = "VdrError";
    this.httpStatus = httpStatus;
    this.degradedFallback = degradedFallback;
  }
}

export interface VdrRoomRecord {
  dataroomId: string;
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
  dataroomId: string;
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
