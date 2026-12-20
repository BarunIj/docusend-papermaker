import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const OCR_INGEST_FEATURE_ID = "R35-F30" as const;

export const OCR_INGEST_EVENT_TYPE =
  "com.signet.r35.r34_neural_ocr_r43_attachment_ingestion.v1" as const;

export const OCR_INGEST_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/ocr-ingest" as const;

export const OCR_ENGINE_TIERS = [
  "TESSERACT_CPU",
  "SURYA_FAST",
  "PADDLE_OCR",
  "MINICPM_V",
] as const;

export type OcrEngineTier = (typeof OCR_ENGINE_TIERS)[number];

export const OCR_JOB_STATUSES = [
  "QUEUED",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
  "DEGRADED",
] as const;

export type OcrJobStatus = (typeof OCR_JOB_STATUSES)[number];

export const ATTACHMENT_SOURCE_TYPES = [
  "EMAIL_ATTACHMENT",
  "DIRECT_UPLOAD",
  "WEBHOOK_INGEST",
  "S3_SYNC",
] as const;

export type AttachmentSourceType = (typeof ATTACHMENT_SOURCE_TYPES)[number];

export interface OcrExtractionPayload {
  sourceType: AttachmentSourceType;
  filename: string;
  mimeType: string;
  fileSizeBytes: number;
  languageHints: string[];
  hasHandwriting: boolean;
  hasComplexTables: boolean;
  isLowScanDpi: boolean;
  routingReason: string;
  extractedTextPreview?: string;
  extractedBlocksCount?: number;
  degradedFallback?: boolean;
  failureReason?: string;
}

export interface OcrExtractionJobRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  engineTier: OcrEngineTier;
  pageCount: number;
  confidenceScore: number;
  msPerPage: number;
  status: OcrJobStatus;
  version: number;
  auditChecksum: string;
  payloadJson: OcrExtractionPayload;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateOcrJobInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  pageCount?: number;
  confidenceScore?: number;
  preferredEngineTier?: OcrEngineTier;
  sourceType?: AttachmentSourceType;
  filename: string;
  mimeType?: string;
  fileSizeBytes?: number;
  languageHints?: string[];
  hasHandwriting?: boolean;
  hasComplexTables?: boolean;
  isLowScanDpi?: boolean;
  extractedTextPreview?: string;
  extractedBlocksCount?: number;
}

export interface UpdateOcrJobInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status?: OcrJobStatus;
  engineTier?: OcrEngineTier;
  confidenceScore?: number;
  msPerPage?: number;
  failureReason?: string;
  extractedTextPreview?: string;
  extractedBlocksCount?: number;
}

export interface DeleteOcrJobInput {
  teamId: string;
  id: string;
}

export interface ListOcrJobsFilter {
  teamId: string;
  documentId?: string;
  status?: OcrJobStatus;
  engineTier?: OcrEngineTier;
  limit?: number;
  offset?: number;
}

export interface EngineRoutingInput {
  confidenceScore?: number;
  preferredEngineTier?: OcrEngineTier;
  languageHints?: string[];
  hasHandwriting?: boolean;
  hasComplexTables?: boolean;
  isLowScanDpi?: boolean;
}

export interface EngineRoutingDecision {
  engineTier: OcrEngineTier;
  estimatedMsPerPage: number;
  expectedConfidence: number;
  routingReason: string;
}

export interface OcrIngestEventData {
  featureId: typeof OCR_INGEST_FEATURE_ID;
  action: "CREATED" | "UPDATED" | "DELETED" | "DEGRADED";
  jobId: string;
  teamId: string;
  documentId: string;
  engineTier: OcrEngineTier;
  status: OcrJobStatus;
  version: number;
  confidenceScore: number;
  msPerPage: number;
  auditChecksum: string;
  actorUserId: string;
}

export type OcrIngestCloudEvent = CloudEventEnvelope<OcrIngestEventData>;

export interface CreateOcrJobResult {
  job: OcrExtractionJobRecord;
  idempotentReplay: boolean;
  degraded: boolean;
  event: OcrIngestCloudEvent;
}

export interface UpdateOcrJobResult {
  job: OcrExtractionJobRecord;
  event: OcrIngestCloudEvent;
}

export interface DeleteOcrJobResult {
  deleted: true;
  id: string;
  teamId: string;
  event: OcrIngestCloudEvent;
}

export class OcrIngestServiceError extends Error {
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
    this.name = "OcrIngestServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
