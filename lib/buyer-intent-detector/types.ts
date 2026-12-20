import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_ID = "R35-F43" as const;

export const BUYER_INTENT_EVENT_TYPE =
  "com.signet.r35.buyer_intent_drop_off_anomaly_detector.v1" as const;

export const BUYER_INTENT_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/buyer-intent-detector" as const;

export type BuyerIntentStatus =
  "HIGH_CONVICTION" | "SKIMMING" | "BOT_FILTERED" | "DEGRADED";

export interface BuyerIntentPayload {
  rawDwellMs: number;
  pageWordCount: number;
  expectedReadMs: number;
  normalizedDwellMs: number;
  dwellRatio: number;
  dropOffPage: number | null;
  totalPages: number;
  scrollDepthPct: number;
  isHeadless: boolean;
  botUserAgentDetected: boolean;
  rapidPageBurst: boolean;
  botReasonCodes: string[];
  degradedReason?: string;
  metadata?: Record<string, unknown>;
}

export interface BuyerIntentSignalRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  viewerSessionId: string;
  intentScore: number;
  normalizedDwellMs: number;
  botFiltered: boolean;
  status: BuyerIntentStatus;
  version: number;
  auditChecksum: string;
  payloadJson: BuyerIntentPayload;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface BuyerIntentSignalDTO {
  id: string;
  teamId: string;
  idempotencyKey: string;
  viewerSessionId: string;
  intentScore: number;
  normalizedDwellMs: number;
  botFiltered: boolean;
  status: BuyerIntentStatus;
  version: number;
  auditChecksum: string;
  payloadJson: BuyerIntentPayload;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface BuyerIntentSignalMutationResult {
  signal: BuyerIntentSignalDTO;
  event: CloudEventEnvelope<Record<string, unknown>>;
  deduplicated: boolean;
  degraded: boolean;
}

export interface BuyerIntentEvaluationResult {
  intentScore: number;
  normalizedDwellMs: number;
  expectedReadMs: number;
  dwellRatio: number;
  botFiltered: boolean;
  botReasonCodes: string[];
  status: BuyerIntentStatus;
}

export interface CreateBuyerIntentInput {
  teamId: string;
  idempotencyKey: string;
  viewerSessionId: string;
  rawDwellMs: number;
  pageWordCount: number;
  dropOffPage?: number | null;
  totalPages?: number;
  scrollDepthPct?: number;
  userAgent?: string;
  isHeadless?: boolean;
  webdriverDetected?: boolean;
  pagesPerSecond?: number;
  metadata?: Record<string, unknown>;
}

export interface UpdateBuyerIntentInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: BuyerIntentStatus;
  metadata?: Record<string, unknown>;
}

export interface DeleteBuyerIntentInput {
  teamId: string;
  id: string;
}

export interface ListBuyerIntentQuery {
  teamId: string;
  viewerSessionId?: string;
  status?: BuyerIntentStatus;
  limit?: number;
}
