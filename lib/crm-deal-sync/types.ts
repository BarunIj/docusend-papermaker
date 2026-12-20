export const CRM_PROVIDERS = [
  "TWENTY_CRM",
  "HUBSPOT",
  "SALESFORCE",
  "PIPEDRIVE",
] as const;
export type CrmProvider = (typeof CRM_PROVIDERS)[number];

export const SYNC_DIRECTIONS = [
  "BIDIRECTIONAL",
  "INBOUND",
  "OUTBOUND",
] as const;
export type SyncDirection = (typeof SYNC_DIRECTIONS)[number];

export const SYNC_STATUSES = [
  "SYNCED",
  "PENDING",
  "CONFLICT",
  "FAILED",
  "DEGRADED",
] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

export const DEAL_HEALTH_SEVERITIES = ["INFO", "WARNING", "CRITICAL"] as const;
export type DealHealthSeverity = (typeof DEAL_HEALTH_SEVERITIES)[number];

export const ALLOWED_PII_FIELDS = [
  "firstName",
  "lastName",
  "company",
  "jobTitle",
  "region",
  "segment",
  "lifecycleStage",
  "accountTier",
] as const;
export type AllowedPiiField = (typeof ALLOWED_PII_FIELDS)[number];

export interface DealHealthNote {
  code: string;
  rule: "R38";
  severity: DealHealthSeverity;
  message: string;
  recordedAt: string;
}

export interface CrmDealSyncRecordDTO {
  id: string;
  teamId: string;
  provider: CrmProvider;
  dealId: string;
  canonicalEmailHash: string;
  contactEmailMasked: string;
  dealStage: string;
  syncDirection: SyncDirection;
  status: SyncStatus;
  piiMappingJson: Record<string, string>;
  healthNotesJson: DealHealthNote[];
  payloadDigestHex: string;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CrmDealSyncUsageEventDTO {
  id: string;
  teamId: string;
  syncRecordId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
  createdAt: Date;
}

export interface UpsertCrmDealSyncInput {
  teamId: string;
  provider: CrmProvider;
  dealId: string;
  canonicalEmailHash: string;
  contactEmailMasked: string;
  dealStage: string;
  syncDirection: SyncDirection;
  status: SyncStatus;
  piiMappingJson: Record<string, string>;
  healthNotesJson: DealHealthNote[];
  payloadDigestHex: string;
  idempotencyKey: string | null;
}

export interface UpdateCrmDealSyncInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  dealStage?: string;
  syncDirection?: SyncDirection;
  status?: SyncStatus;
  piiMappingJson?: Record<string, string>;
  healthNotesJson?: DealHealthNote[];
  payloadDigestHex?: string;
}

export interface AppendUsageEventInput {
  teamId: string;
  syncRecordId: string | null;
  actorId: string;
  eventType: string;
  units?: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson?: Record<string, unknown>;
}

export interface ListSyncRecordsFilter {
  teamId: string;
  provider?: CrmProvider;
  status?: SyncStatus;
  dealId?: string;
  includeDeleted?: boolean;
  limit?: number;
}

export class CrmDealSyncError extends Error {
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
    this.name = "CrmDealSyncError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

export interface CrmDealSyncRepository {
  listByTeam(filter: ListSyncRecordsFilter): Promise<CrmDealSyncRecordDTO[]>;
  findById(teamId: string, id: string): Promise<CrmDealSyncRecordDTO | null>;
  findByCanonicalDeal(
    teamId: string,
    canonicalEmailHash: string,
    dealId: string,
  ): Promise<CrmDealSyncRecordDTO | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CrmDealSyncRecordDTO | null>;
  create(input: UpsertCrmDealSyncInput): Promise<CrmDealSyncRecordDTO>;
  updateByIdOptimistic(
    input: UpdateCrmDealSyncInput,
  ): Promise<CrmDealSyncRecordDTO>;
  softDeleteCascading(teamId: string, id: string): Promise<boolean>;
  appendUsageEvent(
    input: AppendUsageEventInput,
  ): Promise<CrmDealSyncUsageEventDTO>;
  listUsageEvents(
    teamId: string,
    syncRecordId?: string,
  ): Promise<CrmDealSyncUsageEventDTO[]>;
}
