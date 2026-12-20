import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const PDF_EXPORT_FEATURE_ID = "R35-F24" as const;

export const PDF_EXPORT_EVENT_TYPE =
  "com.signet.r35.r01_deterministic_pdf_branded_report_export.v1" as const;

export const PDF_EXPORT_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/pdf-export" as const;

export const PDF_EXPORT_STATUSES = [
  "QUEUED",
  "RENDERING",
  "COMPLETED",
  "FAILED",
  "DEGRADED",
] as const;

export type PdfExportStatus = (typeof PDF_EXPORT_STATUSES)[number];

export const PDF_EXPORT_FORMATS = [
  "PDF_A",
  "PDF_1_7",
  "BRANDED_REPORT_PDF",
] as const;

export type PdfExportFormat = (typeof PDF_EXPORT_FORMATS)[number];

export const PDF_PAGE_SIZES = ["A4", "LETTER", "LEGAL"] as const;
export type PdfPageSize = (typeof PDF_PAGE_SIZES)[number];

export const PDF_ORIENTATIONS = ["portrait", "landscape"] as const;
export type PdfOrientation = (typeof PDF_ORIENTATIONS)[number];

export const PDF_BLOCK_KINDS = [
  "heading",
  "paragraph",
  "table",
  "metric",
  "signature",
  "divider",
  "callout",
] as const;
export type PdfBlockKind = (typeof PDF_BLOCK_KINDS)[number];

export interface PdfBrandTheme {
  brandName?: string;
  logoUrl?: string;
  primaryColor: string;
  accentColor: string;
  fontFamily: string;
  headerText?: string;
  footerText?: string;
  watermarkText?: string;
}

export interface PdfTemplateBlock {
  id: string;
  kind: PdfBlockKind;
  content: string;
  style?: Record<string, string | number | boolean>;
}

export interface PdfTemplateAst {
  schemaVersion: "1.0";
  featureId: typeof PDF_EXPORT_FEATURE_ID;
  documentId: string;
  templateKey: string;
  format: PdfExportFormat;
  locale: string;
  pageSize: PdfPageSize;
  orientation: PdfOrientation;
  brand: PdfBrandTheme;
  blocks: PdfTemplateBlock[];
  metadata?: Record<string, unknown>;
}

export interface DocumentExportJobRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  templateKey: string;
  format: string;
  artifactSha256: string;
  renderMs: number;
  status: PdfExportStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateExportJobInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  templateKey: string;
  format: PdfExportFormat;
  locale: string;
  pageSize: PdfPageSize;
  orientation: PdfOrientation;
  brand: PdfBrandTheme;
  blocks: PdfTemplateBlock[];
  metadata?: Record<string, unknown>;
  renderMs?: number;
  status?: PdfExportStatus;
}

export interface UpdateExportJobInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: PdfExportStatus;
  renderMs?: number;
  metadata?: Record<string, unknown>;
}

export interface ListExportJobsInput {
  teamId: string;
  documentId?: string;
  status?: PdfExportStatus;
  limit: number;
}

export interface DeleteExportJobInput {
  teamId: string;
  id: string;
}

export interface PdfExportCloudEventData {
  featureId: typeof PDF_EXPORT_FEATURE_ID;
  action: "created" | "deduplicated" | "degraded" | "updated" | "deleted";
  teamId: string;
  jobId: string;
  documentId?: string;
  templateKey?: string;
  format?: string;
  artifactSha256?: string;
  status?: PdfExportStatus;
  version?: number;
  auditChecksum?: string;
  actorUserId: string;
}

export type PdfExportCloudEvent = CloudEventEnvelope<PdfExportCloudEventData>;

export interface ExportJobMutationResult {
  job: DocumentExportJobRecord;
  deduplicated: boolean;
  degraded: boolean;
  event: PdfExportCloudEvent;
}

export interface ExportJobListResult {
  items: DocumentExportJobRecord[];
  total: number;
  degraded: boolean;
}

export interface ExportJobDeleteResult {
  deleted: true;
  id: string;
  teamId: string;
  event: PdfExportCloudEvent;
}

export type PdfExportErrorCode =
  | "VALIDATION_ERROR"
  | "TENANT_ISOLATION_VIOLATION"
  | "RATE_LIMITED"
  | "CIRCUIT_BREAKER_OPEN"
  | "EXPORT_JOB_NOT_FOUND"
  | "OPTIMISTIC_LOCK_CONFLICT"
  | "STORAGE_UNAVAILABLE";

export class PdfExportServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: PdfExportErrorCode;
  public readonly retryAfterSec?: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    httpStatus: number,
    code: PdfExportErrorCode,
    message: string,
    options?: {
      retryAfterSec?: number;
      details?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = "PdfExportServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = options?.retryAfterSec;
    this.details = options?.details;
  }
}
