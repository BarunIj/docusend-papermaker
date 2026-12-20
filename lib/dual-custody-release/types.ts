export const DUAL_CUSTODY_RELEASE_FEATURE_ID = "R35-F59" as const;

export const DUAL_CUSTODY_RELEASE_EVENT_TYPE =
  "com.signet.r35.dual_custody_two_key_release_approval.v1" as const;

export const DUAL_CUSTODY_RELEASE_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/dual-custody-release" as const;

export const DUAL_CUSTODY_RELEASE_STATUSES = [
  "PENDING",
  "RELEASED",
  "REJECTED",
  "ESCALATED",
  "DEGRADED",
] as const;

export type DualCustodyReleaseStatus =
  (typeof DUAL_CUSTODY_RELEASE_STATUSES)[number];

export interface DualCustodyApprovalEntry {
  approverUserId: string;
  decision: "APPROVE" | "REJECT";
  decidedAt: string;
  note?: string;
}

export interface DualCustodyReleaseRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  folderId: string;
  requiredQuorum: number;
  approvalsJson: DualCustodyApprovalEntry[];
  status: DualCustodyReleaseStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateDualCustodyReleaseInput {
  teamId: string;
  idempotencyKey: string;
  folderId: string;
  requiredQuorum?: number;
  payloadJson?: Record<string, unknown>;
}

export interface UpdateDualCustodyReleaseInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  decision?: "APPROVE" | "REJECT";
  note?: string;
  status?: DualCustodyReleaseStatus;
  payloadJson?: Record<string, unknown>;
}

export interface DeleteDualCustodyReleaseInput {
  id: string;
  teamId: string;
}

export interface ListDualCustodyReleaseInput {
  teamId: string;
  folderId?: string;
  status?: DualCustodyReleaseStatus;
  limit?: number;
}
