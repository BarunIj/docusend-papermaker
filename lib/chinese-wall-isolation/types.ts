import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const CHINESE_WALL_FEATURE_ID = "R35-F56" as const;

export const CHINESE_WALL_EVENT_TYPE =
  "com.signet.r35.multi_stage_chinese_wall_clean_team_isolation.v1" as const;

export const CHINESE_WALL_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/chinese-wall-isolation" as const;

export type ChineseWallStatus = "ACTIVE" | "SIMULATED" | "REVOKED" | "DEGRADED";

export interface IsolatedGroup {
  groupId: string;
  label: string;
  stage: string;
  isCleanTeam: boolean;
  memberIds: string[];
  allowedDocumentIds: string[];
}

export interface AccessAttempt {
  viewerGroupId: string;
  viewerId: string;
  targetGroupId: string;
  documentId: string;
  isCleanTeamMember?: boolean;
}

export interface SimulationViolation {
  viewerGroupId: string;
  viewerId: string;
  targetGroupId: string;
  documentId: string;
  reason: "CROSS_WALL_LEAK" | "CLEAN_TEAM_GATE_DENIED" | "UNKNOWN_GROUP";
}

export interface SimulationResult {
  totalAttempts: number;
  allowedViews: number;
  deniedCrossWallViews: number;
  deniedCleanTeamViews: number;
  crossWallViewsExposed: number;
  zeroCrossWallGuarantee: boolean;
  violations: SimulationViolation[];
  simulatedAt: string;
}

export interface ChineseWallPolicyPayload {
  featureId: typeof CHINESE_WALL_FEATURE_ID;
  simulation?: SimulationResult;
  notes?: string;
  lastEventId?: string;
  degradedReason?: string;
}

export interface ChineseWallPolicyRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  wallGroupKeyHash: string;
  isolatedGroupsJson: IsolatedGroup[];
  cleanTeamOnly: boolean;
  status: ChineseWallStatus;
  version: number;
  auditChecksum: string;
  payloadJson: ChineseWallPolicyPayload;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ChineseWallPolicyDTO {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  wallGroupKeyHash: string;
  isolatedGroups: IsolatedGroup[];
  cleanTeamOnly: boolean;
  status: ChineseWallStatus;
  version: number;
  auditChecksum: string;
  payload: ChineseWallPolicyPayload;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChineseWallMutationResult {
  policy: ChineseWallPolicyDTO;
  idempotentReplay: boolean;
  degraded: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export type ChineseWallErrorCode =
  | "VALIDATION_ERROR"
  | "TENANT_ISOLATION_VIOLATION"
  | "NOT_FOUND"
  | "OPTIMISTIC_LOCK_CONFLICT"
  | "RATE_LIMITED"
  | "CIRCUIT_OPEN"
  | "CROSS_WALL_LEAK_DETECTED"
  | "REPOSITORY_ERROR";

export class ChineseWallError extends Error {
  public readonly httpStatus: number;
  public readonly code: ChineseWallErrorCode;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: ChineseWallErrorCode,
    message: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "ChineseWallError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

export function toChineseWallPolicyDTO(
  record: ChineseWallPolicyRecord,
): ChineseWallPolicyDTO {
  return {
    id: record.id,
    teamId: record.teamId,
    idempotencyKey: record.idempotencyKey,
    dataroomId: record.dataroomId,
    wallGroupKeyHash: record.wallGroupKeyHash,
    isolatedGroups: record.isolatedGroupsJson,
    cleanTeamOnly: record.cleanTeamOnly,
    status: record.status,
    version: record.version,
    auditChecksum: record.auditChecksum,
    payload: record.payloadJson,
    createdByUserId: record.createdByUserId,
    createdAt:
      record.createdAt instanceof Date
        ? record.createdAt.toISOString()
        : String(record.createdAt),
    updatedAt:
      record.updatedAt instanceof Date
        ? record.updatedAt.toISOString()
        : String(record.updatedAt),
  };
}
