export type PitchPublishStatus =
  "PUBLISHED" | "DEGRADED" | "ROLLED_BACK" | "ARCHIVED";

export type PitchSourceTool =
  "PRESENTON" | "SLIDES_AI" | "PPTX_IMPORT" | "FIGMA_DECK" | "API";

export type RevisionAction = "INITIAL_PUBLISH" | "ATOMIC_SWAP" | "ROLLBACK";

export type PitchPublishUsageEventType =
  | "INITIAL_PUBLISH"
  | "ATOMIC_SWAP"
  | "ROLLBACK"
  | "METADATA_UPDATE"
  | "CASCADE_DELETE";

export interface PitchPublishRevisionEntry {
  revision: number;
  revisionId: string;
  bundleChecksumHex: string;
  signatureHex: string;
  title: string;
  teaserSummary: string;
  sourceTool: string;
  action: RevisionAction;
  publishedBy: string;
  publishedAt: string;
  restoredFromRevision?: number;
}

export interface PitchPublishPipelineRecord {
  id: string;
  teamId: string;
  dataroomId: string;
  linkSlug: string;
  title: string;
  sourceTool: string;
  status: string;
  activeRevision: number;
  bundleChecksumHex: string;
  teaserSummary: string;
  revisionHistoryJson: unknown;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PitchPublishUsageEventRecord {
  id: string;
  teamId: string;
  pipelineId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: unknown;
  createdAt: Date;
}

export interface CreatePipelineData {
  teamId: string;
  dataroomId: string;
  linkSlug: string;
  title: string;
  sourceTool: string;
  status: string;
  activeRevision: number;
  bundleChecksumHex: string;
  teaserSummary: string;
  revisionHistoryJson: PitchPublishRevisionEntry[];
  idempotencyKey: string | null;
}

export interface UpdatePipelineOptimisticData {
  title?: string;
  sourceTool?: string;
  status?: string;
  activeRevision?: number;
  bundleChecksumHex?: string;
  teaserSummary?: string;
  revisionHistoryJson?: PitchPublishRevisionEntry[];
  idempotencyKey?: string | null;
}

export interface CreateUsageEventData {
  teamId: string;
  pipelineId: string | null;
  actorId: string;
  eventType: PitchPublishUsageEventType;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
}

export interface PitchPublishRepository {
  listByTeam(
    teamId: string,
    options?: { dataroomId?: string; status?: string; limit?: number },
  ): Promise<PitchPublishPipelineRecord[]>;
  findById(
    teamId: string,
    id: string,
    options?: { includeDeleted?: boolean },
  ): Promise<PitchPublishPipelineRecord | null>;
  findBySlug(
    teamId: string,
    linkSlug: string,
    options?: { includeDeleted?: boolean },
  ): Promise<PitchPublishPipelineRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PitchPublishPipelineRecord | null>;
  createPipeline(data: CreatePipelineData): Promise<PitchPublishPipelineRecord>;
  updatePipelineWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdatePipelineOptimisticData,
  ): Promise<PitchPublishPipelineRecord | null>;
  recordUsageEvent(
    data: CreateUsageEventData,
  ): Promise<PitchPublishUsageEventRecord>;
  findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PitchPublishUsageEventRecord | null>;
  listUsageEventsByPipeline(
    teamId: string,
    pipelineId: string,
  ): Promise<PitchPublishUsageEventRecord[]>;
  cascadeDeletePipeline(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<{ deleted: boolean; purgedUsageEvents: number; reason?: string }>;
}

export class PitchPublishPipelineError extends Error {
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
    this.name = "PitchPublishPipelineError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = options?.retryAfterSec;
  }
}

export interface PublishPipelineInput {
  teamId: string;
  actorId: string;
  dataroomId: string;
  title: string;
  linkSlug?: string;
  sourceTool?: PitchSourceTool;
  bundlePayload: string;
  teaserHighlight?: string;
  idempotencyKey?: string;
}

export interface AtomicSwapInput {
  teamId: string;
  actorId: string;
  pipelineId: string;
  expectedVersion: number;
  title?: string;
  sourceTool?: PitchSourceTool;
  bundlePayload: string;
  teaserHighlight?: string;
  idempotencyKey?: string;
}

export interface RollbackRevisionInput {
  teamId: string;
  actorId: string;
  pipelineId: string;
  expectedVersion: number;
  targetRevision: number;
  idempotencyKey?: string;
}

export interface UpdateMetadataInput {
  teamId: string;
  actorId: string;
  pipelineId: string;
  expectedVersion: number;
  title?: string;
  teaserSummary?: string;
  status?: PitchPublishStatus;
  linkSlug?: string;
}

export interface DeletePipelineInput {
  teamId: string;
  actorId: string;
  pipelineId: string;
  expectedVersion?: number;
}
