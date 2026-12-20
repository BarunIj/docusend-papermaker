import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const DEAL_VELOCITY_FEATURE_ID = "R35-F49" as const;

export const DEAL_VELOCITY_EVENT_TYPE =
  "com.signet.r35.deal_velocity_term_sheet_readiness_predictor.v1" as const;

export const DEAL_VELOCITY_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/deal-velocity-predictor" as const;

export const DEAL_VELOCITY_STATUSES = [
  "ACTIVE",
  "CLOSED_WON",
  "STALLED",
  "DEGRADED",
] as const;

export type DealVelocityStatus = (typeof DEAL_VELOCITY_STATUSES)[number];

/**
 * Strictly non-PII engagement and deal-stage signals used for
 * Bayesian prior calibration and multi-stakeholder depth survival scoring.
 */
export interface DealVelocitySignals {
  stakeholderCount: number;
  executiveSponsorEngaged: boolean;
  legalReviewStarted: boolean;
  documentViewsCount: number;
  avgResponseHours: number;
  redlineRounds: number;
  historicalSampleSize: number;
  historicalWinRate?: number;
  historicalMedianDaysToClose?: number;
}

export interface DealVelocityPayload {
  signals: DealVelocitySignals;
  survivalScore: number;
  stakeholderDepthFactor: number;
  readinessTier: "HIGH" | "MEDIUM" | "LOW";
  effectiveSampleSize: number;
  priorWeight: number;
  degradedReason?: string;
  notes?: string;
}

export interface DealVelocityPredictionRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dealId: string;
  closeProbabilityPct: number;
  estimatedDaysToClose: number;
  bayesianPriorUsed: boolean;
  status: DealVelocityStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateDealVelocityPredictionInput {
  idempotencyKey: string;
  dealId: string;
  signals: DealVelocitySignals;
  notes?: string;
}

export interface UpdateDealVelocityPredictionInput {
  id: string;
  expectedVersion: number;
  status?: DealVelocityStatus;
  signals?: DealVelocitySignals;
  notes?: string;
}

export interface PredictionMutationResult {
  record: DealVelocityPredictionRecord;
  event: CloudEventEnvelope<Record<string, unknown>>;
  deduplicated: boolean;
  degraded: boolean;
}

export interface PredictionComputationResult {
  closeProbabilityPct: number;
  estimatedDaysToClose: number;
  bayesianPriorUsed: boolean;
  survivalScore: number;
  stakeholderDepthFactor: number;
  readinessTier: "HIGH" | "MEDIUM" | "LOW";
  effectiveSampleSize: number;
  priorWeight: number;
}

export interface DealVelocityPredictorErrorDetails {
  httpStatus: number;
  code: string;
  retryAfterSec?: number;
}

export class DealVelocityPredictorError extends Error {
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
    this.name = "DealVelocityPredictorError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
