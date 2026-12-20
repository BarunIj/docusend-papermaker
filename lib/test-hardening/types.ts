export type HardeningRunStatus =
  | "QUEUED"
  | "RUNNING"
  | "PASSED"
  | "FAILED"
  | "DEGRADED_FALLBACK";

export interface TestDagNode {
  id: string;
  suite: string;
  dependsOn: string[];
}

export interface TestHardeningRunRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  suiteName: string;
  status: HardeningRunStatus;
  dagGraphJson: TestDagNode[];
  payloadJson: Record<string, unknown>;
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  version: number;
  auditChecksum: string;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface TestHardeningCheckpointRecord {
  id: string;
  teamId: string;
  runId: string;
  nodeId: string;
  status: "PASSED" | "FAILED";
  durationMs: number;
  auditChecksum: string;
  createdAt: Date;
}

export interface CreateHardeningRunInput {
  teamId: string;
  idempotencyKey: string;
  suiteName: string;
  dagNodes: TestDagNode[];
  metadata?: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateHardeningRunInput {
  teamId: string;
  runId: string;
  expectedVersion: number;
  status: HardeningRunStatus;
  passedCount: number;
  failedCount: number;
  skippedCount: number;
}

export interface RecordCheckpointInput {
  teamId: string;
  runId: string;
  nodeId: string;
  status: "PASSED" | "FAILED";
}

export interface DegradedFallbackEnvelope {
  code: "OWN03_PROVIDER_UNAVAILABLE";
  retryable: true;
  degraded_fallback_used: true;
  correlation_id: string;
  executionOrder: string[];
}

export class TestHardeningError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.name = "TestHardeningError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}
