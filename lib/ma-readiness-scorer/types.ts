export const FEATURE_ID = "R35-F42" as const;

export const MA_READINESS_EVENT_TYPE =
  "com.signet.r35.automated_ma_index_readiness_gap_scorer.v1" as const;

export const MA_READINESS_EVENT_SOURCE =
  "/docusend_papermaker/ma-readiness-scorer" as const;

export const READY_COVERAGE_THRESHOLD_PCT = 85 as const;

export const MA_READINESS_STATUSES = [
  "READY",
  "NEEDS_REMEDIATION",
  "INCOMPLETE",
  "DEGRADED",
] as const;

export type MaReadinessStatus = (typeof MA_READINESS_STATUSES)[number];

export interface MaReadinessScoreRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  sectorTaxonomy: string;
  coveragePct: number;
  missingDocsJson: string[];
  status: MaReadinessStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CoverageEvaluationResult {
  sectorTaxonomy: string;
  requiredDocs: string[];
  presentDocs: string[];
  missingDocs: string[];
  coveragePct: number;
  status: MaReadinessStatus;
}

export interface CreateMaReadinessScoreInput {
  teamId: string;
  idempotencyKey: string;
  sectorTaxonomy: string;
  presentDocs: string[];
  requiredDocs?: string[];
  metadata?: Record<string, unknown>;
}

export interface UpdateMaReadinessScoreInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  status?: MaReadinessStatus;
  presentDocs?: string[];
  requiredDocs?: string[];
  sectorTaxonomy?: string;
  metadata?: Record<string, unknown>;
}

export interface ListMaReadinessScoresInput {
  teamId: string;
  sectorTaxonomy?: string;
  status?: MaReadinessStatus;
  limit?: number;
}

export interface MaReadinessEventData {
  featureId: typeof FEATURE_ID;
  action: "created" | "updated" | "deleted" | "degraded";
  recordId: string;
  teamId: string;
  actorUserId: string;
  sectorTaxonomy: string;
  coveragePct: number;
  status: MaReadinessStatus;
  version: number;
  auditChecksum: string;
}
