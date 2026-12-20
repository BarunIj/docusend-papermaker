export type VaultStatus = "DRAFT" | "ACTIVE" | "SEALED" | "ARCHIVED";

export type StorageTier = "R2_COLD_ARCHIVE" | "S3_GLACIER_DEEP";

export type CovenantStatus = "COMPLIANT" | "PENDING" | "AT_RISK" | "BREACHED";

export type EarnoutMilestoneStatus =
  "PENDING" | "IN_PROGRESS" | "ACHIEVED" | "MISSED" | "DISPUTED";

export interface CovenantItem {
  id: string;
  title: string;
  description?: string;
  dueDate?: string;
  owner?: string;
  status: CovenantStatus;
}

export interface EarnoutMilestone {
  id: string;
  title: string;
  description?: string;
  targetAmountCents?: number;
  currency?: string;
  dueDate?: string;
  status: EarnoutMilestoneStatus;
  dependsOn: string[];
}

export interface PostCloseVaultRecord {
  id: string;
  teamId: string;
  dealId: string;
  title: string;
  status: VaultStatus;
  storageTier: StorageTier;
  wormSealed: boolean;
  wormRetentionUntil: Date;
  closingBinderDigest: string;
  covenantsJson: CovenantItem[];
  earnoutMilestonesJson: EarnoutMilestone[];
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PostCloseUsageEventRecord {
  id: string;
  teamId: string;
  vaultId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
  createdAt: Date;
}

export interface PostCloseVaultView {
  id: string;
  teamId: string;
  dealId: string;
  title: string;
  status: VaultStatus;
  storageTier: StorageTier;
  wormSealed: boolean;
  wormRetentionUntil: string;
  closingBinderDigest: string;
  covenants: CovenantItem[];
  earnoutMilestones: EarnoutMilestone[];
  version: number;
  signature: string;
  degradedMode: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePostCloseVaultInput {
  teamId: string;
  actorId: string;
  dealId: string;
  title: string;
  status?: VaultStatus;
  storageTier?: StorageTier;
  wormSealed?: boolean;
  wormRetentionUntil?: Date | string;
  closingBinderDigest: string;
  covenants?: CovenantItem[];
  earnoutMilestones?: EarnoutMilestone[];
  idempotencyKey?: string;
}

export interface UpdatePostCloseVaultInput {
  teamId: string;
  actorId: string;
  id: string;
  expectedVersion: number;
  title?: string;
  status?: VaultStatus;
  storageTier?: StorageTier;
  wormSealed?: boolean;
  wormRetentionUntil?: Date | string;
  closingBinderDigest?: string;
  covenants?: CovenantItem[];
  earnoutMilestones?: EarnoutMilestone[];
  idempotencyKey?: string;
}

export interface DeletePostCloseVaultInput {
  teamId: string;
  actorId: string;
  id: string;
  expectedVersion: number;
  idempotencyKey?: string;
}

export interface ListPostCloseVaultsOptions {
  teamId: string;
  dealId?: string;
  status?: VaultStatus;
  storageTier?: StorageTier;
  includeDeleted?: boolean;
  limit?: number;
}

export interface CreateVaultRecordData {
  id?: string;
  teamId: string;
  dealId: string;
  title: string;
  status: VaultStatus;
  storageTier: StorageTier;
  wormSealed: boolean;
  wormRetentionUntil: Date;
  closingBinderDigest: string;
  covenantsJson: CovenantItem[];
  earnoutMilestonesJson: EarnoutMilestone[];
  idempotencyKey: string | null;
  version: number;
}

export interface UpdateVaultRecordData {
  teamId: string;
  id: string;
  expectedVersion: number;
  title?: string;
  status?: VaultStatus;
  storageTier?: StorageTier;
  wormSealed?: boolean;
  wormRetentionUntil?: Date;
  closingBinderDigest?: string;
  covenantsJson?: CovenantItem[];
  earnoutMilestonesJson?: EarnoutMilestone[];
}

export interface CreateUsageEventData {
  teamId: string;
  vaultId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
}

export interface PostCloseVaultErrorDetails {
  code: string;
  httpStatus: number;
  message: string;
  retryAfterSec?: number;
  details?: Record<string, unknown>;
}

export class PostCloseVaultError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly retryAfterSec?: number;
  public readonly details?: Record<string, unknown>;

  constructor(params: PostCloseVaultErrorDetails) {
    super(params.message);
    this.name = "PostCloseVaultError";
    this.code = params.code;
    this.httpStatus = params.httpStatus;
    this.retryAfterSec = params.retryAfterSec;
    this.details = params.details;
  }
}

export function serializeVaultRecord(
  record: PostCloseVaultRecord,
  signature: string,
  degradedMode: boolean,
): PostCloseVaultView {
  return {
    id: record.id,
    teamId: record.teamId,
    dealId: record.dealId,
    title: record.title,
    status: record.status,
    storageTier: record.storageTier,
    wormSealed: record.wormSealed,
    wormRetentionUntil: record.wormRetentionUntil.toISOString(),
    closingBinderDigest: record.closingBinderDigest,
    covenants: record.covenantsJson,
    earnoutMilestones: record.earnoutMilestonesJson,
    version: record.version,
    signature,
    degradedMode,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
