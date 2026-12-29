export type LiveCobrowsingStatus = "ACTIVE" | "PAUSED" | "DEGRADED" | "ENDED";

export interface CobrowsingActionItem {
  id: string;
  text: string;
  assignee?: string;
  dueDate?: string;
  loggedAt: string;
  source: "R38_AUTO_LOGGED" | "HOST_MANUAL";
}

export interface CobrowsingTelemetry {
  pointerSlaTargetMs: number;
  lastPointerSlaMet: boolean;
  maxObservedSyncMs: number;
  avgSyncMs: number;
  syncSamples: number;
  reconnectCount: number;
  lastReconciledAt?: string;
  degradedReason?: string;
}

export interface LiveCobrowsingSessionRecord {
  id: string;
  teamId: string;
  dataroomId: string;
  documentId: string;
  hostUserId: string;
  title: string;
  status: string;
  currentPage: number;
  pointerX: number;
  pointerY: number;
  pointerSyncMs: number;
  reconnectSequence: number;
  actionItemsJson: unknown;
  telemetryJson: unknown;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LiveCobrowsingUsageEventRecord {
  id: string;
  teamId: string;
  sessionId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: unknown;
  createdAt: Date;
}

export interface LiveCobrowsingSessionView {
  id: string;
  teamId: string;
  dataroomId: string;
  documentId: string;
  hostUserId: string;
  title: string;
  status: string;
  currentPage: number;
  pointerX: number;
  pointerY: number;
  pointerSyncMs: number;
  pointerSlaTargetMs: number;
  pointerSlaMet: boolean;
  reconnectSequence: number;
  actionItems: CobrowsingActionItem[];
  telemetry: CobrowsingTelemetry;
  idempotencyKey: string | null;
  version: number;
  signature: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSessionInput {
  teamId: string;
  dataroomId: string;
  documentId: string;
  hostUserId: string;
  title: string;
  currentPage?: number;
  pointerX?: number;
  pointerY?: number;
  pointerSyncMs?: number;
  idempotencyKey?: string;
  actionItems?: Array<{
    text: string;
    assignee?: string;
    dueDate?: string;
    source?: "R38_AUTO_LOGGED" | "HOST_MANUAL";
  }>;
}

export interface UpdateSessionInput {
  teamId: string;
  sessionId: string;
  actorId: string;
  expectedVersion: number;
  title?: string;
  status?: LiveCobrowsingStatus;
  currentPage?: number;
  pointerX?: number;
  pointerY?: number;
  pointerSyncMs?: number;
  reconnectSequence?: number;
  appendActionItem?: {
    text: string;
    assignee?: string;
    dueDate?: string;
    source?: "R38_AUTO_LOGGED" | "HOST_MANUAL";
  };
  idempotencyKey?: string;
}

export interface ListSessionsInput {
  teamId: string;
  dataroomId?: string;
  status?: string;
  limit?: number;
}

export interface DeleteSessionInput {
  teamId: string;
  sessionId: string;
  actorId: string;
  expectedVersion?: number;
  idempotencyKey?: string;
}

export class LiveCobrowsingError extends Error {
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
    this.name = "LiveCobrowsingError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}

export const POINTER_SYNC_SLA_MS = 60;
export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 100;
