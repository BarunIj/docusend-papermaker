export type LpBatchRoomStatus = "DRY_RUN" | "VERIFIED" | "COMMITTED" | "FAILED";

export type LpAclPermission = "VIEW" | "DOWNLOAD_WATERMARKED" | "NO_RESHARE";

export const MAX_LP_FANOUT_COUNT = 500;
export const DEFAULT_CIRCUIT_BREAKER_FAILURE_THRESHOLD = 5;
export const DEFAULT_CIRCUIT_BREAKER_WINDOW_MS = 30_000;
export const DEFAULT_RATE_LIMIT_CAPACITY = 30;
export const DEFAULT_RATE_LIMIT_REFILL_PER_SECOND = 1;

export const LP_BATCH_ROOMS_SECRET_ENV_KEYS = [
  "LP_BATCH_ROOMS_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export interface LpAllocationInput {
  lpId: string;
  lpName: string;
  lpEmail: string;
  attachmentFileName: string;
  attachmentSha256: string;
  k1FormRef?: string;
  commitmentAmountUsd?: number;
  coverNoteSubject?: string;
  coverNoteBody?: string;
}

export interface LpAllocation extends LpAllocationInput {
  roomSlug: string;
  watermarkText: string;
  aclPermissions: LpAclPermission[];
}

export interface LpCoverNote {
  lpId: string;
  lpEmail: string;
  subject: string;
  body: string;
  quarterLabel: string;
  generatedAt: string;
  sourceRef: "R38";
}

export interface LpBatchRoomRunRecord {
  id: string;
  teamId: string;
  fundName: string;
  quarterLabel: string;
  status: LpBatchRoomStatus;
  manifestChecksumHex: string;
  lpCount: number;
  dryRunVerified: boolean;
  lpAllocationsJson: LpAllocation[];
  coverNotesJson: LpCoverNote[];
  committedAt: Date | null;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type LpBatchRoomUsageEventType =
  | "DRY_RUN_CREATED"
  | "DRY_RUN_VERIFIED"
  | "COVER_NOTES_UPDATED"
  | "FANOUT_COMMITTED"
  | "RUN_DELETED";

export interface LpBatchRoomUsageEventRecord {
  id: string;
  teamId: string;
  runId: string | null;
  actorId: string;
  eventType: LpBatchRoomUsageEventType;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
  createdAt: Date;
}

export interface CreateRunRepoInput {
  id?: string;
  teamId: string;
  fundName: string;
  quarterLabel: string;
  status: LpBatchRoomStatus;
  manifestChecksumHex: string;
  lpCount: number;
  dryRunVerified: boolean;
  lpAllocationsJson: LpAllocation[];
  coverNotesJson: LpCoverNote[];
  committedAt?: Date | null;
  idempotencyKey?: string | null;
}

export interface UpdateRunRepoPatch {
  status?: LpBatchRoomStatus;
  dryRunVerified?: boolean;
  coverNotesJson?: LpCoverNote[];
  committedAt?: Date | null;
}

export interface AppendUsageEventRepoInput {
  id?: string;
  teamId: string;
  runId: string | null;
  actorId: string;
  eventType: LpBatchRoomUsageEventType;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
}

export interface ListRunsRepoFilter {
  teamId: string;
  status?: LpBatchRoomStatus;
  quarterLabel?: string;
  limit?: number;
}

export interface LpBatchRoomsRepository {
  createRun(input: CreateRunRepoInput): Promise<LpBatchRoomRunRecord>;
  findRunById(
    teamId: string,
    runId: string,
  ): Promise<LpBatchRoomRunRecord | null>;
  findRunByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<LpBatchRoomRunRecord | null>;
  listRuns(filter: ListRunsRepoFilter): Promise<LpBatchRoomRunRecord[]>;
  updateRunWithVersion(
    teamId: string,
    runId: string,
    expectedVersion: number,
    patch: UpdateRunRepoPatch,
  ): Promise<LpBatchRoomRunRecord | null>;
  deleteRunCascade(teamId: string, runId: string): Promise<boolean>;
  appendUsageEvent(
    input: AppendUsageEventRepoInput,
  ): Promise<LpBatchRoomUsageEventRecord>;
  listUsageEvents(
    teamId: string,
    runId?: string,
  ): Promise<LpBatchRoomUsageEventRecord[]>;
}

export interface FanoutRoomReceipt {
  lpId: string;
  lpName: string;
  lpEmail: string;
  roomSlug: string;
  attachmentFileName: string;
  attachmentSha256: string;
  watermarkText: string;
  aclPermissions: LpAclPermission[];
  coverNote: LpCoverNote | null;
}

export interface CreateDryRunServiceInput {
  teamId: string;
  actorId: string;
  fundName: string;
  quarterLabel: string;
  csvPayload?: string;
  allocations?: LpAllocationInput[];
  idempotencyKey?: string;
}

export interface VerifyDryRunServiceInput {
  teamId: string;
  actorId: string;
  runId: string;
  manifestChecksumHex: string;
  expectedVersion: number;
  idempotencyKey?: string;
}

export interface CommitFanoutServiceInput {
  teamId: string;
  actorId: string;
  runId: string;
  manifestChecksumHex: string;
  expectedVersion: number;
  idempotencyKey?: string;
}

export interface UpdateCoverNotesServiceInput {
  teamId: string;
  actorId: string;
  runId: string;
  expectedVersion: number;
  coverNotes: Array<{
    lpId: string;
    subject: string;
    body: string;
  }>;
  idempotencyKey?: string;
}

export interface DeleteRunServiceInput {
  teamId: string;
  actorId: string;
  runId: string;
}

export class LpBatchRoomError extends Error {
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
    this.name = "LpBatchRoomError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}

export class EnvConfigError extends LpBatchRoomError {
  constructor(message: string, envKeys?: readonly string[]) {
    super(500, "ENV_CONFIG_ERROR", message, envKeys ? { envKeys } : undefined);
    this.name = "EnvConfigError";
  }
}
