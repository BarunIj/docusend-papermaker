import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_ID = "R35-F64" as const;
export const VDR_TRANSLATION_OVERLAY_EVENT_TYPE =
  "com.signet.r35.multi_language_instant_vdr_overlay_glossary_lock.v1" as const;
export const VDR_TRANSLATION_OVERLAY_EVENT_SOURCE =
  "urn:signet:docusend-papermaker:r35-f64:vdr-translation-overlay" as const;

export const OVERLAY_STATUSES = [
  "ACTIVE",
  "STALE",
  "DISABLED",
  "DEGRADED",
] as const;

export type OverlayStatus = (typeof OVERLAY_STATUSES)[number];

export interface GlossaryLockTerm {
  sourceTerm: string;
  lockedTranslation: string;
  caseSensitive?: boolean;
  category?: string;
}

export interface GlossaryLockConfig {
  lockedTerms: GlossaryLockTerm[];
  jurisdiction?: string;
  enforceExactMatch?: boolean;
}

export interface OverlayRenderMetadata {
  originalTextHash: string;
  sourceCharCount: number;
  renderedOverlayText: string;
  appliedTerms: Array<{
    sourceTerm: string;
    lockedTranslation: string;
    occurrences: number;
  }>;
  untranslatedTermsCount: number;
  nonDestructive: true;
  unofficialBannerText: string;
  unofficialBannerEnforced: true;
  targetLocale: string;
}

export interface VdrTranslationOverlayPayload {
  featureId: typeof FEATURE_ID;
  documentId: string;
  targetLocale: string;
  sourceText?: string;
  render: OverlayRenderMetadata;
  notes?: string;
  metadata?: Record<string, unknown>;
}

export interface VdrTranslationOverlayRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  targetLocale: string;
  glossaryLockJson: GlossaryLockConfig;
  unofficialBanner: boolean;
  status: OverlayStatus;
  version: number;
  auditChecksum: string;
  payloadJson: VdrTranslationOverlayPayload;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateOverlayInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  targetLocale: string;
  sourceText: string;
  glossaryLock: GlossaryLockConfig;
  unofficialBanner?: boolean;
  notes?: string;
  metadata?: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateOverlayStatusInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  status: OverlayStatus;
  glossaryLock?: GlossaryLockConfig;
  sourceText?: string;
  unofficialBanner?: boolean;
  notes?: string;
  updatedByUserId: string;
}

export interface ListOverlaysFilter {
  teamId: string;
  documentId?: string;
  targetLocale?: string;
  status?: OverlayStatus;
  limit?: number;
}

export interface OverlayMutationResult {
  record: VdrTranslationOverlayRecord;
  idempotentReplay: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export interface OverlayListResult {
  items: VdrTranslationOverlayRecord[];
  degraded: boolean;
  reason?: string;
}
