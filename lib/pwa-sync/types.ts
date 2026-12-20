import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const PWA_SYNC_FEATURE_ID = "R35-F34" as const;
export const PWA_SYNC_EVENT_TYPE =
  "com.signet.r35.offline_first_responsive_pwa_push_alerts.v1" as const;
export const PWA_SYNC_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/pwa-sync" as const;
export const LIGHTHOUSE_PWA_SLA_MIN = 95 as const;

export const PWA_SYNC_STATUSES = [
  "SYNCED",
  "QUEUED",
  "CONFLICT",
  "DEGRADED",
] as const;

export type PwaSyncStatus = (typeof PWA_SYNC_STATUSES)[number];

export interface MobileSyncCursorRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  deviceId: string;
  cursorToken: string;
  pendingMutations: number;
  pushSubscribed: boolean;
  lighthouseScore: number;
  status: PwaSyncStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateMobileSyncCursorInput {
  teamId: string;
  idempotencyKey: string;
  deviceId: string;
  cursorToken: string;
  pendingMutations: number;
  pushSubscribed: boolean;
  lighthouseScore: number;
  status?: PwaSyncStatus;
  payloadJson: Record<string, unknown>;
}

export interface UpdateMobileSyncCursorInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  status?: PwaSyncStatus;
  cursorToken?: string;
  pendingMutations?: number;
  pushSubscribed?: boolean;
  lighthouseScore?: number;
  payloadJson?: Record<string, unknown>;
}

export interface ListMobileSyncCursorsFilter {
  teamId: string;
  deviceId?: string;
  status?: PwaSyncStatus;
  limit: number;
}

export interface PwaSyncSlaEvaluation {
  lighthouseScore: number;
  slaMin: number;
  slaCompliant: boolean;
  reconciledStatus: PwaSyncStatus;
  degradedReason: string | null;
}

export interface PwaSyncCloudEventData {
  featureId: typeof PWA_SYNC_FEATURE_ID;
  action: "cursor.created" | "cursor.updated" | "cursor.deleted";
  teamId: string;
  actorUserId: string;
  cursorId: string;
  deviceId: string;
  status: PwaSyncStatus;
  version: number;
  lighthouseScore: number;
  slaCompliant: boolean;
  pendingMutations: number;
  pushSubscribed: boolean;
  auditChecksum: string;
}

export type PwaSyncCloudEvent = CloudEventEnvelope<PwaSyncCloudEventData>;

export interface CreateCursorResult {
  record: MobileSyncCursorRecord;
  idempotentReplay: boolean;
  sla: PwaSyncSlaEvaluation;
  event: PwaSyncCloudEvent;
}

export interface UpdateCursorResult {
  record: MobileSyncCursorRecord;
  sla: PwaSyncSlaEvaluation;
  event: PwaSyncCloudEvent;
}

export interface DeleteCursorResult {
  deleted: true;
  id: string;
  teamId: string;
  event: PwaSyncCloudEvent;
}

export class PwaSyncError extends Error {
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
    this.name = "PwaSyncError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}
