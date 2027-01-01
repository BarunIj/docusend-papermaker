import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_ID = "R35-F44" as const;

export const EVENT_TYPE =
  "com.signet.r35.cross_document_contradiction_metric_drift_scanner.v1" as const;

export const EVENT_SOURCE =
  "/api/v2/docusend_papermaker/metric-drift-scanner" as const;

export const VARIANCE_THRESHOLD_PCT = 5;

export const SIGNING_SECRET_ENV_VARS = [
  "DOCUSEND_METRIC_DRIFT_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export type MetricDriftStatus =
  | "CONTRADICTION"
  | "CONSISTENT"
  | "REVIEWED"
  | "DEGRADED";

export type MetricCurrency =
  | "USD"
  | "EUR"
  | "GBP"
  | "INR"
  | "CAD"
  | "AUD"
  | "JPY";

export type MetricPeriod = "ANNUAL" | "QUARTERLY" | "MONTHLY";

export interface MetricObservationInput {
  value: number;
  currency: MetricCurrency;
  period: MetricPeriod;
  asOf?: string;
  excerpt?: string;
}

export interface NormalizedMetricObservation {
  rawValue: number;
  rawCurrency: MetricCurrency;
  rawPeriod: MetricPeriod;
  normalizedValueUsdAnnual: number;
  currencyRateToUsd: number;
  periodMultiplierToAnnual: number;
  asOf?: string;
  excerpt?: string;
}

export interface MetricDriftPayload {
  sourceObservation: NormalizedMetricObservation;
  comparisonObservation: NormalizedMetricObservation;
  thresholdPct: number;
  normalizedDeltaUsdAnnual: number;
  notes?: string;
  cloudEventId?: string;
  degradedReason?: string;
}

export interface MetricDriftScanRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  metricName: string;
  sourceDocId: string;
  comparisonDocId: string;
  variancePct: number;
  status: MetricDriftStatus;
  version: number;
  auditChecksum: string;
  payloadJson: MetricDriftPayload;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateMetricDriftScanInput {
  teamId: string;
  idempotencyKey: string;
  metricName: string;
  sourceDocId: string;
  comparisonDocId: string;
  sourceObservation: MetricObservationInput;
  comparisonObservation: MetricObservationInput;
  notes?: string;
}

export interface UpdateMetricDriftScanInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status: MetricDriftStatus;
  notes?: string;
}

export interface ListMetricDriftScansQuery {
  teamId: string;
  metricName?: string;
  status?: MetricDriftStatus;
  limit?: number;
}

export interface DeleteMetricDriftScanInput {
  teamId: string;
  id: string;
}

export interface MetricDriftScanEventData {
  featureId: typeof FEATURE_ID;
  teamId: string;
  scanId: string;
  metricName: string;
  sourceDocId: string;
  comparisonDocId: string;
  variancePct: number;
  status: MetricDriftStatus;
  version: number;
  actorUserId: string;
  action: "SCAN_CREATED" | "SCAN_UPDATED" | "SCAN_DELETED" | "SCAN_DEGRADED";
  idempotentReplay?: boolean;
}

export interface MetricDriftScanResult {
  scan: MetricDriftScanRecord;
  event: CloudEventEnvelope<MetricDriftScanEventData>;
  idempotentReplay: boolean;
  degraded: boolean;
}

export interface MetricDriftListResult {
  scans: MetricDriftScanRecord[];
  degraded: boolean;
  count: number;
}

export interface MetricDriftDeleteResult {
  deleted: boolean;
  id: string;
  teamId: string;
  event: CloudEventEnvelope<MetricDriftScanEventData>;
}

export class MetricDriftServiceError extends Error {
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
    this.name = "MetricDriftServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
