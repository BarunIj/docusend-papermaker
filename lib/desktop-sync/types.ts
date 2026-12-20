import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const DESKTOP_SYNC_FEATURE_ID = "R35-F39" as const;
export const DESKTOP_SYNC_EVENT_TYPE =
  "com.signet.r35.standalone_desktop_application.v1" as const;
export const DESKTOP_SYNC_EVENT_SOURCE =
  "urn:docusend:papermaker:desktop-sync" as const;

export type DesktopSyncStatus =
  "SYNCED" | "PENDING_RECONCILE" | "CONFLICT" | "DEGRADED";

export type DesktopDeltaOpType =
  "UPSERT" | "DELETE" | "RECONCILE" | "CHECKPOINT";

export interface DesktopDeltaOperation {
  opId: string;
  seq: number;
  type: DesktopDeltaOpType;
  entityId: string;
  encryptedBlobRef?: string;
  checksum?: string;
  clientTimestamp?: string;
}

export interface DesktopSyncRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  deviceId: string;
  lastSeq: number;
  pendingOpsJson: DesktopDeltaOperation[];
  airGappedMode: boolean;
  status: DesktopSyncStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateDesktopSyncInput {
  teamId: string;
  idempotencyKey: string;
  deviceId: string;
  lastSeq: number;
  pendingOps: DesktopDeltaOperation[];
  airGappedMode: boolean;
  status?: DesktopSyncStatus;
  payload?: Record<string, unknown>;
}

export interface UpdateDesktopSyncInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  lastSeq?: number;
  pendingOps?: DesktopDeltaOperation[];
  airGappedMode?: boolean;
  status?: DesktopSyncStatus;
  payload?: Record<string, unknown>;
}

export interface DeleteDesktopSyncInput {
  teamId: string;
  id: string;
}

export interface DeltaReconciliationResult {
  appliedOps: DesktopDeltaOperation[];
  remainingPendingOps: DesktopDeltaOperation[];
  nextLastSeq: number;
  hasConflict: boolean;
  conflictReason: string | null;
  status: DesktopSyncStatus;
}

export interface DesktopSyncEventPayload {
  featureId: typeof DESKTOP_SYNC_FEATURE_ID;
  action: "CREATE" | "UPDATE" | "DELETE";
  recordId: string;
  teamId: string;
  deviceId: string;
  lastSeq: number;
  airGappedMode: boolean;
  status: DesktopSyncStatus;
  version: number;
  auditChecksum: string;
  actorUserId: string;
}

export interface DesktopSyncMutationResult {
  record: DesktopSyncRecord;
  event: CloudEventEnvelope<DesktopSyncEventPayload>;
  deduplicated: boolean;
  reconciliation?: DeltaReconciliationResult;
}

export interface DesktopSyncDeleteResult {
  deletedId: string;
  teamId: string;
  event: CloudEventEnvelope<DesktopSyncEventPayload>;
}

export interface ListDesktopSyncOptions {
  teamId: string;
  deviceId?: string;
  status?: DesktopSyncStatus;
  limit?: number;
}

export class DesktopSyncError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DesktopSyncError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}
