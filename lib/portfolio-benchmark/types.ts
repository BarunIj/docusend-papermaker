export const FUNDING_STAGES = [
  "SEED",
  "SERIES_A",
  "SERIES_B",
  "GROWTH",
  "MA",
] as const;

export type FundingStage = (typeof FUNDING_STAGES)[number];

export const COHORT_STATUSES = ["PUBLISHED", "SUPPRESSED", "ARCHIVED"] as const;

export type CohortStatus = (typeof COHORT_STATUSES)[number];

export const USAGE_EVENT_TYPES = [
  "COHORT_PUBLISHED",
  "COHORT_UPDATED",
  "COHORT_QUERIED",
  "COHORT_COMPARED",
  "COHORT_DELETED",
] as const;

export type UsageEventType = (typeof USAGE_EVENT_TYPES)[number];

/** Minimum number of rooms required per cohort to guarantee k-anonymity. */
export const K_ANONYMITY_MIN = 20;

export interface ClosedDealBaseline {
  fundingStage: FundingStage;
  medianSlideCount: number;
  medianDwellSeconds: number;
  p75DwellSeconds: number;
  closeRatePct: number;
}

export interface BenchmarkMetrics {
  baselineRef: "R38";
  fundingStage: FundingStage;
  sector: string;
  stratificationKey: string;
  sampleBiasGuard: "STRATIFIED_OK" | "UNDER_SAMPLED";
  closedDealBaseline: ClosedDealBaseline;
  dwellDeltaVsClosedSeconds: number;
  dwellDeltaPct: number;
  slideCountDeltaVsClosed: number;
  closeRateDeltaPts: number;
  p75ToMedianRatio: number;
  estimatedPercentileBand: {
    p25DwellSeconds: number;
    p50DwellSeconds: number;
    p75DwellSeconds: number;
    p90DwellSeconds: number;
  };
  computedAt: string;
}

export interface PortfolioBenchmarkCohortRecord {
  id: string;
  teamId: string;
  cohortName: string;
  fundingStage: FundingStage;
  sector: string;
  sampleSizeK: number;
  kAnonymityMin: number;
  status: CohortStatus;
  medianSlideCount: number;
  medianDwellSeconds: number;
  p75DwellSeconds: number;
  closeRatePct: number;
  benchmarkMetricsJson: Record<string, unknown>;
  cohortDigestHex: string;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PortfolioBenchmarkUsageEventRecord {
  id: string;
  teamId: string;
  cohortId: string | null;
  actorId: string;
  eventType: UsageEventType;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
  createdAt: Date;
}

export interface CreateCohortInput {
  cohortName: string;
  fundingStage: FundingStage;
  sector: string;
  sampleSizeK: number;
  kAnonymityMin?: number;
  medianSlideCount: number;
  medianDwellSeconds: number;
  p75DwellSeconds: number;
  closeRatePct: number;
  idempotencyKey?: string;
}

export interface UpdateCohortInput {
  id: string;
  expectedVersion: number;
  cohortName?: string;
  fundingStage?: FundingStage;
  sector?: string;
  sampleSizeK?: number;
  status?: CohortStatus;
  medianSlideCount?: number;
  medianDwellSeconds?: number;
  p75DwellSeconds?: number;
  closeRatePct?: number;
}

export interface ListCohortsFilter {
  teamId: string;
  fundingStage?: FundingStage;
  sector?: string;
  status?: CohortStatus;
  includeDeleted?: boolean;
}

export interface CompareRoomInput {
  cohortId: string;
  roomSlideCount: number;
  roomMedianDwellSeconds: number;
}

export interface RoomBenchmarkComparison {
  cohortId: string;
  cohortName: string;
  fundingStage: FundingStage;
  sector: string;
  sampleSizeK: number;
  baselineRef: "R38";
  dwellDeltaVsCohortMedianSeconds: number;
  dwellDeltaVsClosedDealsSeconds: number;
  slideDeltaVsCohortMedian: number;
  estimatedDwellPercentile: number;
  signal: "OUTPERFORMING" | "IN_LINE" | "BELOW_BENCHMARK";
  cohortDigestHex: string;
}

export interface PortfolioBenchmarkListResult {
  cohorts: PortfolioBenchmarkCohortRecord[];
  usageEvents: PortfolioBenchmarkUsageEventRecord[];
  degraded: boolean;
  kAnonymityMin: number;
}

export class PortfolioBenchmarkError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "PortfolioBenchmarkError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}
