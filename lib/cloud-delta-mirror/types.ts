export const CLOUD_MIRROR_PROVIDERS = [
  "S3",
  "GOOGLE_DRIVE",
  "SHAREPOINT",
] as const;

export type CloudMirrorProvider = (typeof CLOUD_MIRROR_PROVIDERS)[number];

export const CLOUD_MIRROR_JOB_STATUSES = [
  "ACTIVE",
  "PAUSED",
  "SYNCING",
  "BACKOFF",
  "DEGRADED",
  "FAILED",
  "DELETED",
] as const;

export type CloudMirrorJobStatus = (typeof CLOUD_MIRROR_JOB_STATUSES)[number];

export interface DependencyEdge {
  from: string;
  to: string;
}

export interface MaterialChangeFlag {
  flag: "R38";
  filePath: string;
  previousChecksumHex: string;
  nextChecksumHex: string;
  reason: string;
  detectedAt: string;
}

export interface CloudDeltaMirrorJobRecord {
  id: string;
  teamId: string;
  dataroomId: string;
  provider: CloudMirrorProvider;
  sourceUri: string;
  oauthScopesJson: string[];
  status: CloudMirrorJobStatus;
  lastChecksumHex: string;
  retryCount: number;
  nextRetryAt: Date | null;
  materialChangesJson: MaterialChangeFlag[];
  dependencyGraphJson: DependencyEdge[];
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CloudDeltaMirrorUsageEventRecord {
  id: string;
  teamId: string;
  jobId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
  createdAt: Date;
}

export interface CreateMirrorJobInput {
  teamId: string;
  dataroomId: string;
  provider: CloudMirrorProvider;
  sourceUri: string;
  oauthScopes: string[];
  lastChecksumHex: string;
  dependencyGraph?: DependencyEdge[];
  idempotencyKey?: string;
  actorId: string;
}

export interface PatchMirrorJobInput {
  teamId: string;
  jobId: string;
  expectedVersion: number;
  actorId: string;
  action: "DELTA_SYNC" | "RECORD_FAILURE" | "RESET_RETRY" | "UPDATE_CONFIG";
  nextChecksumHex?: string;
  filePath?: string;
  materialChangeReason?: string;
  oauthScopes?: string[];
  dependencyGraph?: DependencyEdge[];
  status?: Exclude<CloudMirrorJobStatus, "DELETED">;
  failureReason?: string;
  idempotencyKey?: string;
}

export interface DeleteMirrorJobInput {
  teamId: string;
  jobId: string;
  actorId: string;
  idempotencyKey?: string;
}

export interface CreateJobRepoData {
  id?: string;
  teamId: string;
  dataroomId: string;
  provider: CloudMirrorProvider;
  sourceUri: string;
  oauthScopesJson: string[];
  status: CloudMirrorJobStatus;
  lastChecksumHex: string;
  retryCount: number;
  nextRetryAt: Date | null;
  materialChangesJson: MaterialChangeFlag[];
  dependencyGraphJson: DependencyEdge[];
  idempotencyKey: string | null;
  version: number;
}

export interface UpdateJobRepoData {
  oauthScopesJson?: string[];
  status?: CloudMirrorJobStatus;
  lastChecksumHex?: string;
  retryCount?: number;
  nextRetryAt?: Date | null;
  materialChangesJson?: MaterialChangeFlag[];
  dependencyGraphJson?: DependencyEdge[];
  version: number;
  deletedAt?: Date | null;
}

export interface CreateUsageEventRepoData {
  id?: string;
  teamId: string;
  jobId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
}

export interface CloudDeltaMirrorRepository {
  createJob(data: CreateJobRepoData): Promise<CloudDeltaMirrorJobRecord>;
  findJobById(
    teamId: string,
    jobId: string,
  ): Promise<CloudDeltaMirrorJobRecord | null>;
  findJobByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CloudDeltaMirrorJobRecord | null>;
  listJobs(teamId: string): Promise<CloudDeltaMirrorJobRecord[]>;
  updateJobWithVersion(
    teamId: string,
    jobId: string,
    expectedVersion: number,
    data: UpdateJobRepoData,
  ): Promise<CloudDeltaMirrorJobRecord | null>;
  deleteJobCascade(teamId: string, jobId: string): Promise<boolean>;
  appendUsageEvent(
    data: CreateUsageEventRepoData,
  ): Promise<CloudDeltaMirrorUsageEventRecord>;
  findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CloudDeltaMirrorUsageEventRecord | null>;
  listUsageEvents(
    teamId: string,
    jobId?: string,
  ): Promise<CloudDeltaMirrorUsageEventRecord[]>;
}

export class CloudDeltaMirrorError extends Error {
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
    this.name = "CloudDeltaMirrorError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}

export interface DeltaSyncResult {
  job: CloudDeltaMirrorJobRecord;
  deltaDetected: boolean;
  materialChangeFlag: MaterialChangeFlag | null;
  usageEvent: CloudDeltaMirrorUsageEventRecord;
  degraded: boolean;
}

export interface ListJobsResult {
  jobs: CloudDeltaMirrorJobRecord[];
  usageEvents: CloudDeltaMirrorUsageEventRecord[];
  degraded: boolean;
  circuitOpen: boolean;
}
