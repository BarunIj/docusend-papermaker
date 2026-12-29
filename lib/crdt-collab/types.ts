import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_ID = "R35-F22" as const;

export const CRDT_COLLAB_EVENT_TYPE =
  "com.signet.r35.r11_crdt_multiplayer_co_editing_presence.v1" as const;

export const CRDT_COLLAB_EVENT_SOURCE =
  "/docusend-papermaker/api/v2/crdt-collab" as const;

export type CrdtSnapshotStatus = "SYNCED" | "MERGING" | "CONFLICT" | "DEGRADED";

export interface PresenceCursor {
  userId: string;
  displayName?: string;
  color?: string;
  anchor: number;
  head: number;
  updatedAt: string;
}

export interface CrdtPayload {
  cursors?: PresenceCursor[];
  peerCount?: number;
  clockMap?: Record<string, number>;
  lastMergeSummary?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface CrdtSnapshotRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  roomId: string;
  stateVectorHex: string;
  activeEditors: number;
  propagationMs: number;
  status: CrdtSnapshotStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateCrdtSnapshotInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  roomId: string;
  stateVectorHex: string;
  activeEditors?: number;
  propagationMs?: number;
  status?: CrdtSnapshotStatus;
  payloadJson?: Record<string, unknown>;
  createdByUserId: string;
}

export interface MergeCrdtSnapshotInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  incomingStateVectorHex?: string;
  activeEditors?: number;
  propagationMs?: number;
  status?: CrdtSnapshotStatus;
  payloadJson?: Record<string, unknown>;
  updatedByUserId: string;
}

export interface ListCrdtSnapshotsQuery {
  teamId: string;
  documentId?: string;
  roomId?: string;
  status?: CrdtSnapshotStatus;
  limit?: number;
  offset?: number;
}

export interface CrdtStateVectorMergeResult {
  mergedStateVectorHex: string;
  mergedClock: Record<string, number>;
  hadDivergence: boolean;
  byteLength: number;
}

export interface CrdtListResult {
  items: CrdtSnapshotRecord[];
  total: number;
  degraded: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export interface CrdtCreateResult {
  data: CrdtSnapshotRecord;
  idempotentReplay: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export interface CrdtMergeResult {
  data: CrdtSnapshotRecord;
  merge?: CrdtStateVectorMergeResult;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export interface CrdtDeleteResult {
  deleted: boolean;
  id: string;
  teamId: string;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export type CrdtCollabErrorCode =
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "TENANT_ISOLATION_VIOLATION"
  | "VERSION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "RATE_LIMIT_EXCEEDED"
  | "CIRCUIT_OPEN"
  | "INTERNAL_ERROR";

export class CrdtCollabError extends Error {
  public readonly httpStatus: number;
  public readonly code: CrdtCollabErrorCode;
  public readonly retryAfterSec?: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    httpStatus: number,
    code: CrdtCollabErrorCode,
    message: string,
    options?: {
      retryAfterSec?: number;
      details?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = "CrdtCollabError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = options?.retryAfterSec;
    this.details = options?.details;
  }
}
