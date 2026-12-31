export type VersionDiffStatus = "READY" | "REVIEWED" | "ARCHIVED" | "DEGRADED";

export interface SemanticBlockDelta {
  page: number;
  blockId: string;
  changeType: "ADDED" | "REMOVED" | "MODIFIED";
  summary: string;
  pixelDiffRatio: number;
}

export interface VersionDiffOverlayRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  fromVersion: number;
  toVersion: number;
  renderLatencyMs: number;
  deltasJson: unknown;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface VersionDiffCloudEvent<T = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: "com.signet.r35.redline_version_diff_visual_overlay.v1";
  time: string;
  datacontenttype: "application/json";
  subject: string;
  data: T;
}

export class VersionDiffOverlayError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "VersionDiffOverlayError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
