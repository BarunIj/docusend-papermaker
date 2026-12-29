export const CLEANROOM_BROWSER_STREAM_FEATURE_ID = "R35-F53" as const;

export const CLEANROOM_BROWSER_STREAM_EVENT_TYPE =
  "com.signet.r35.ephemeral_clean_room_browser_streaming.v1" as const;

export const CLEANROOM_BROWSER_STREAM_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/cleanroom-browser-stream" as const;

export const CLEANROOM_BROWSER_STREAM_SIGNING_ENV_VARS = [
  "CLEANROOM_BROWSER_STREAM_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export const FRAME_LATENCY_SLA_MS = 80;
export const BANDWIDTH_CONSTRAINED_KBPS_THRESHOLD = 1500;

export const CLEANROOM_STREAM_STATUSES = [
  "STREAMING",
  "TERMINATED",
  "THROTTLED",
  "DEGRADED",
] as const;

export type CleanroomStreamStatus = (typeof CLEANROOM_STREAM_STATUSES)[number];

export const CLEANROOM_STREAM_CODECS = ["AV1", "WEBP_TILE"] as const;

export type CleanroomStreamCodec = (typeof CLEANROOM_STREAM_CODECS)[number];

export interface CleanroomStreamPayload {
  bandwidthKbps: number;
  slaMet: boolean;
  adaptiveFallbackApplied: boolean;
  fallbackReason?: string;
  tileSizePx: number;
  clientCachePolicy: "NO_STORE_ZERO_CACHE";
  rawBytesExposed: false;
  notes?: string;
}

export interface CleanroomBrowserStreamRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  codec: CleanroomStreamCodec | string;
  frameLatencyMs: number;
  zeroClientCache: boolean;
  status: CleanroomStreamStatus | string;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateCleanroomStreamInput {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  codec?: CleanroomStreamCodec;
  frameLatencyMs?: number;
  zeroClientCache?: boolean;
  bandwidthKbps?: number;
  tileSizePx?: number;
  notes?: string;
}

export interface UpdateCleanroomStreamInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status?: CleanroomStreamStatus;
  codec?: CleanroomStreamCodec;
  frameLatencyMs?: number;
  bandwidthKbps?: number;
  notes?: string;
}

export interface DeleteCleanroomStreamInput {
  teamId: string;
  id: string;
}

export interface CleanroomStreamAuditEventData {
  featureId: typeof CLEANROOM_BROWSER_STREAM_FEATURE_ID;
  action: "CREATED" | "UPDATED" | "TERMINATED" | "DELETED";
  streamId: string;
  teamId: string;
  dataroomId: string;
  codec: string;
  frameLatencyMs: number;
  zeroClientCache: boolean;
  slaMet: boolean;
  adaptiveFallbackApplied: boolean;
  status: string;
  version: number;
  auditChecksum: string;
  actorUserId: string;
}
