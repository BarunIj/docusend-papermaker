import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_ID = "R35-F52" as const;

export const EVENT_TYPE_FORENSIC_WATERMARK_GRID =
  "com.signet.r35.dynamic_anti_camera_forensic_watermark_grid.v1" as const;

export const EVENT_SOURCE_FORENSIC_WATERMARK_GRID =
  "urn:signet:r35:forensic-watermark-grid" as const;

export const WATERMARK_GRID_STATUSES = [
  "ACTIVE",
  "ROTATED",
  "REVOKED",
  "DEGRADED",
] as const;

export type WatermarkGridStatus = (typeof WATERMARK_GRID_STATUSES)[number];

export const MIN_LUMINANCE_ALPHA = 0.08;
export const MAX_LUMINANCE_ALPHA = 0.35;
export const DEFAULT_LUMINANCE_ALPHA = 0.18;
export const DEFAULT_GRID_DENSITY = 6;
export const MIN_GRID_DENSITY = 2;
export const MAX_GRID_DENSITY = 24;

export interface WatermarkSteganographyCell {
  row: number;
  col: number;
  bitIndex: number;
  token: string;
  alpha: number;
}

export interface ForensicWatermarkPayload {
  viewerEmail: string;
  viewerIp: string;
  utcTimestamp: string;
  ambientLuminance: number;
  clampedAlpha: number;
  gridDensity: number;
  rotationDeg: number;
  hashSegment: string;
  cells: WatermarkSteganographyCell[];
  degraded: boolean;
  metadata?: Record<string, unknown>;
}

export interface ForensicWatermarkGridRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  forensicHash: string;
  luminanceAlpha: number;
  gridDensity: number;
  status: WatermarkGridStatus;
  version: number;
  auditChecksum: string;
  payloadJson: ForensicWatermarkPayload;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateForensicWatermarkGridInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  viewerEmail: string;
  viewerIp: string;
  utcTimestamp?: string;
  ambientLuminance?: number;
  requestedAlpha?: number;
  gridDensity?: number;
  rotationDeg?: number;
  metadata?: Record<string, unknown>;
}

export interface UpdateForensicWatermarkGridInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status?: WatermarkGridStatus;
  ambientLuminance?: number;
  requestedAlpha?: number;
  gridDensity?: number;
  metadata?: Record<string, unknown>;
}

export interface DeleteForensicWatermarkGridInput {
  teamId: string;
  id: string;
}

export interface ListForensicWatermarkGridsInput {
  teamId: string;
  documentId?: string;
  status?: WatermarkGridStatus;
  limit?: number;
}

export interface ForensicWatermarkGridResult<T> {
  data: T;
  replayed?: boolean;
  degraded?: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export interface ForensicWatermarkGridCreateRecordInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  forensicHash: string;
  luminanceAlpha: number;
  gridDensity: number;
  status: WatermarkGridStatus;
  version: number;
  auditChecksum: string;
  payloadJson: ForensicWatermarkPayload;
  createdByUserId: string;
}

export interface ForensicWatermarkGridUpdateRecordInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: WatermarkGridStatus;
  luminanceAlpha: number;
  gridDensity: number;
  auditChecksum: string;
  payloadJson: ForensicWatermarkPayload;
}

export class ForensicWatermarkGridError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "ForensicWatermarkGridError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
