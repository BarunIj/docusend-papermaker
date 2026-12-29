import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_ID = "R35-F33" as const;

export const I18N_COMPLIANCE_EVENT_TYPE =
  "com.signet.r35.full_i18n_rtl_regional_compliance_pack.v1" as const;

export const I18N_COMPLIANCE_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/i18n-compliance" as const;

export const RTL_BASE_LOCALES = ["ar", "he", "fa", "ur"] as const;

/** Strictly less than 15 KiB (15,360 bytes) gzipped bundle SLA. */
export const MAX_GZIP_BUNDLE_BYTES = 15 * 1024;

export type TextDirection = "LTR" | "RTL";

export type BundleStatus = "PUBLISHED" | "DRAFT" | "ARCHIVED" | "DEGRADED";

export interface I18nOverrideBundleRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  locale: string;
  direction: TextDirection;
  regionCode: string;
  gzipSizeBytes: number;
  status: BundleStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface I18nOverrideBundleDTO {
  id: string;
  teamId: string;
  idempotencyKey: string;
  locale: string;
  direction: TextDirection;
  regionCode: string;
  gzipSizeBytes: number;
  slaCompliant: boolean;
  slaMaxBytes: number;
  status: BundleStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateI18nBundleInput {
  teamId: string;
  idempotencyKey: string;
  locale: string;
  direction?: TextDirection;
  regionCode?: string;
  gzipSizeBytes?: number;
  status?: BundleStatus;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateI18nBundleInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  status?: BundleStatus;
  direction?: TextDirection;
  regionCode?: string;
  gzipSizeBytes?: number;
  payloadJson?: Record<string, unknown>;
}

export interface DeleteI18nBundleInput {
  id: string;
  teamId: string;
  expectedVersion?: number;
}

export interface ListI18nBundlesFilter {
  teamId: string;
  locale?: string;
  status?: BundleStatus;
  regionCode?: string;
  limit?: number;
}

export interface I18nComplianceEventData {
  featureId: typeof FEATURE_ID;
  action: "created" | "updated" | "deleted" | "replayed";
  teamId: string;
  bundleId: string;
  locale: string;
  direction: TextDirection;
  regionCode: string;
  gzipSizeBytes: number;
  slaCompliant: boolean;
  status: BundleStatus;
  version: number;
  auditChecksum: string;
}

export interface I18nMutationResult {
  bundle: I18nOverrideBundleDTO;
  event: CloudEventEnvelope<I18nComplianceEventData>;
  idempotentReplay: boolean;
  degraded: boolean;
  slaWarning?: string;
}

export interface I18nDeleteResult {
  deleted: true;
  id: string;
  teamId: string;
  event: CloudEventEnvelope<I18nComplianceEventData>;
}

export class I18nComplianceError extends Error {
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
    this.name = "I18nComplianceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
