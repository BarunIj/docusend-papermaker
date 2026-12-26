import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_FLAGS_FEATURE_ID = "R35-F25" as const;

export const FEATURE_FLAGS_EVENT_TYPE =
  "com.signet.r35.r16_feature_flags_controlled_rollout_sdk.v1" as const;

export const FEATURE_FLAGS_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/feature-flags" as const;

export type ExperimentAssignmentStatus =
  | "ACTIVE"
  | "PAUSED"
  | "ROLLED_OUT"
  | "DEGRADED";

export interface ExperimentAssignmentRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  flagKey: string;
  subjectKey: string;
  variant: string;
  rolloutPct: number;
  bucketScore: number;
  status: ExperimentAssignmentStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateAssignmentInput {
  teamId: string;
  idempotencyKey: string;
  flagKey: string;
  subjectKey: string;
  rolloutPct?: number;
  treatmentVariant?: string;
  controlVariant?: string;
  status?: ExperimentAssignmentStatus;
  payloadJson?: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateAssignmentInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  rolloutPct?: number;
  variant?: string;
  treatmentVariant?: string;
  controlVariant?: string;
  status?: ExperimentAssignmentStatus;
  payloadJson?: Record<string, unknown>;
}

export interface ListAssignmentsFilter {
  teamId: string;
  flagKey?: string;
  subjectKey?: string;
  status?: ExperimentAssignmentStatus;
  limit?: number;
}

export interface DeleteAssignmentInput {
  teamId: string;
  id: string;
}

export interface FeatureFlagEventData {
  featureId: typeof FEATURE_FLAGS_FEATURE_ID;
  action: "assigned" | "updated" | "deleted";
  teamId: string;
  assignmentId: string;
  flagKey: string;
  subjectKey: string;
  variant?: string;
  rolloutPct?: number;
  bucketScore?: number;
  status?: ExperimentAssignmentStatus;
  version?: number;
  auditChecksum?: string;
  actorUserId: string;
}

export type FeatureFlagCloudEvent = CloudEventEnvelope<FeatureFlagEventData>;

export interface AssignFeatureFlagResult {
  assignment: ExperimentAssignmentRecord;
  replayed: boolean;
  event: FeatureFlagCloudEvent;
}

export interface UpdateFeatureFlagResult {
  assignment: ExperimentAssignmentRecord;
  event: FeatureFlagCloudEvent;
}

export interface DeleteFeatureFlagResult {
  deleted: true;
  id: string;
  teamId: string;
  event: FeatureFlagCloudEvent;
}

export interface ListFeatureFlagsResult {
  featureId: typeof FEATURE_FLAGS_FEATURE_ID;
  teamId: string;
  items: ExperimentAssignmentRecord[];
  degraded: boolean;
  circuitOpen: boolean;
}

export class FeatureFlagsError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    options?: { retryAfterSec?: number },
  ) {
    super(message);
    this.name = "FeatureFlagsError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = options?.retryAfterSec;
  }
}
