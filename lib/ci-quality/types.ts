import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const CI_QUALITY_CLOUD_EVENT_TYPE =
  "com.signet.r35.automated_contract_load_regression_ci_suite.v1" as const;

export const CI_QUALITY_CLOUD_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/ci-quality" as const;

export type CiQualityStatus = "PASSED" | "FAILED";

export interface IdorFuzzMatrixEntry {
  endpoint: string;
  vector: string;
  blocked: boolean;
  httpStatus: number;
}

export interface ContractCheckEntry {
  name: string;
  passed: boolean;
  details?: string;
}

export interface CiQualityGateThresholds {
  minIdorFuzzScore: number;
  maxP95LatencyMs: number;
  maxFailCount: number;
}

export interface CiQualityPayload {
  commitSha?: string;
  branch?: string;
  environment?: string;
  idorMatrix: IdorFuzzMatrixEntry[];
  contractChecks: ContractCheckEntry[];
  thresholds: CiQualityGateThresholds;
  gateReasons: string[];
  metadata?: Record<string, unknown>;
}

export interface CiQualitySnapshotRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  suiteName: string;
  passCount: number;
  failCount: number;
  idorFuzzScore: number;
  p95LatencyMs: number;
  status: CiQualityStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCiQualitySnapshotInput {
  teamId: string;
  idempotencyKey: string;
  suiteName: string;
  passCount: number;
  failCount: number;
  idorFuzzScore?: number;
  p95LatencyMs: number;
  commitSha?: string;
  branch?: string;
  environment?: string;
  idorMatrix?: IdorFuzzMatrixEntry[];
  contractChecks?: ContractCheckEntry[];
  thresholds?: Partial<CiQualityGateThresholds>;
  metadata?: Record<string, unknown>;
}

export interface UpdateCiQualitySnapshotInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  suiteName?: string;
  passCount?: number;
  failCount?: number;
  idorFuzzScore?: number;
  p95LatencyMs?: number;
  commitSha?: string;
  branch?: string;
  environment?: string;
  idorMatrix?: IdorFuzzMatrixEntry[];
  contractChecks?: ContractCheckEntry[];
  thresholds?: Partial<CiQualityGateThresholds>;
  metadata?: Record<string, unknown>;
}

export interface DeleteCiQualitySnapshotInput {
  teamId: string;
  id: string;
  expectedVersion?: number;
}

export interface ListCiQualitySnapshotsFilter {
  teamId: string;
  suiteName?: string;
  status?: CiQualityStatus;
  limit?: number;
}

export interface CiQualityCloudEventData {
  action: "created" | "replayed" | "updated" | "deleted";
  teamId: string;
  snapshotId: string;
  suiteName: string;
  status: CiQualityStatus;
  version: number;
  idorFuzzScore: number;
  p95LatencyMs: number;
  passCount: number;
  failCount: number;
  auditChecksum: string;
  actorUserId: string;
}

export interface CiQualityMutationResult {
  snapshot: CiQualitySnapshotRecord;
  idempotentReplay: boolean;
  checksumValid: boolean;
  cloudEvent: CloudEventEnvelope<CiQualityCloudEventData>;
}

export interface CiQualityDeleteResult {
  deleted: true;
  id: string;
  teamId: string;
  cloudEvent: CloudEventEnvelope<CiQualityCloudEventData>;
}

export interface CiQualityListResult {
  snapshots: Array<CiQualitySnapshotRecord & { checksumValid: boolean }>;
  summary: {
    total: number;
    passed: number;
    failed: number;
    averageIdorFuzzScore: number;
    maxP95LatencyMs: number;
    checksumMismatchCount: number;
  };
}

export class CiQualityServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    options?: {
      details?: Record<string, unknown>;
      retryAfterSec?: number;
    },
  ) {
    super(message);
    this.name = "CiQualityServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = options?.details;
    this.retryAfterSec = options?.retryAfterSec;
  }
}
