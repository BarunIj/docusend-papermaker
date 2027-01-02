import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const HASH_CHAINED_AUDIT_FEATURE_ID = "R35-F58" as const;
export const HASH_CHAINED_AUDIT_EVENT_TYPE =
  "com.signet.r35.immutable_hash_chained_audit_trail_court_export.v1" as const;
export const HASH_CHAINED_AUDIT_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/hash-chained-audit" as const;

export const GENESIS_PREVIOUS_HASH = "0".repeat(64);

export const HASH_CHAINED_AUDIT_STATUSES = [
  "ANCHORED",
  "EXPORTED",
  "VERIFIED",
  "DEGRADED",
] as const;

export type HashChainedAuditStatus =
  (typeof HASH_CHAINED_AUDIT_STATUSES)[number];

export interface HashChainedAuditEntryRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  previousHash: string;
  entryHash: string;
  merkleRoot: string;
  status: HashChainedAuditStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateHashChainedAuditInput {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  status?: HashChainedAuditStatus;
}

export interface UpdateHashChainedAuditStatusInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  status: HashChainedAuditStatus;
  actorUserId: string;
}

export interface DeleteHashChainedAuditInput {
  id: string;
  teamId: string;
}

export interface ListHashChainedAuditInput {
  teamId: string;
  dataroomId?: string;
  status?: HashChainedAuditStatus;
  limit?: number;
}

export interface HashChainEntryVerificationInput {
  id: string;
  teamId: string;
  dataroomId: string;
  previousHash: string;
  entryHash: string;
  merkleRoot: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface HashChainVerificationResult {
  valid: boolean;
  checkedCount: number;
  verifiedCount: number;
  verifiabilityPercent: number;
  computedMerkleRoot: string;
  expectedGenesisHash: string;
  brokenAtIndex: number | null;
  brokenEntryId: string | null;
  reason: string | null;
}

export interface CourtExportBundle {
  featureId: typeof HASH_CHAINED_AUDIT_FEATURE_ID;
  teamId: string;
  dataroomId: string | null;
  exportedAt: string;
  entryCount: number;
  merkleRoot: string;
  verification: HashChainVerificationResult;
  bundleChecksum: string;
  entries: HashChainedAuditEntryRecord[];
}

export interface AuditMutationResponse<TData> {
  featureId: typeof HASH_CHAINED_AUDIT_FEATURE_ID;
  data: TData;
  idempotentReplay?: boolean;
  degraded?: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export interface AuditListResponse {
  featureId: typeof HASH_CHAINED_AUDIT_FEATURE_ID;
  entries: HashChainedAuditEntryRecord[];
  verification: HashChainVerificationResult;
  degraded: boolean;
  exportBundle?: CourtExportBundle;
}

export class HashChainedAuditError extends Error {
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
    this.name = "HashChainedAuditError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
