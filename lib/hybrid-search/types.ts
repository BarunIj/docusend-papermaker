import type { TeamMemberRole } from "@/lib/api/v2/docusend-auth";
import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export type SearchCheckpointStatus =
  "SYNCED" | "SYNCING" | "STALE" | "PAUSED" | "FAILED";

export interface IndexedSearchDocument {
  docId: string;
  title: string;
  content: string;
  embedding: number[];
  quantizedEmbedding?: number[];
  aclRoles: TeamMemberRole[];
  aclUserIds?: string[];
  aclTeamId?: string;
  metadata?: Record<string, unknown>;
  updatedAt?: string;
}

export interface SearchCheckpointPayload {
  documents: IndexedSearchDocument[];
  rrfK: number;
  bm25K1: number;
  bm25B: number;
  quantizationBits: 8;
  lexicalWeight: number;
  vectorWeight: number;
  lastQueryStats?: {
    lastQuery: string;
    lastResultCount: number;
    lastQueriedAt: string;
  };
}

export interface SearchSyncCheckpointRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  indexName: string;
  cursorToken: string;
  indexedDocCount: number;
  status: SearchCheckpointStatus;
  version: number;
  auditChecksum: string;
  payloadJson: SearchCheckpointPayload;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface HybridSearchHit {
  docId: string;
  title: string;
  snippet: string;
  lexicalScore: number;
  lexicalRank: number | null;
  vectorScore: number;
  vectorRank: number | null;
  rrfScore: number;
  aclVerified: boolean;
  metadata?: Record<string, unknown>;
}

export type HybridSearchEventAction =
  | "checkpoint.created"
  | "checkpoint.updated"
  | "checkpoint.deleted"
  | "search.executed";

export interface HybridSearchEventData {
  action: HybridSearchEventAction;
  teamId: string;
  indexName: string;
  checkpointId?: string;
  cursorToken?: string;
  indexedDocCount?: number;
  version?: number;
  actorUserId: string;
  auditChecksum?: string;
  idempotencyReplay?: boolean;
  resultCount?: number;
  aclFilteredCount?: number;
}

export type HybridSearchCloudEvent = CloudEventEnvelope<HybridSearchEventData>;

export interface HybridSearchQueryResult {
  indexName: string;
  query: string;
  totalCandidates: number;
  aclFilteredCount: number;
  hits: HybridSearchHit[];
  checkpointId: string | null;
  cursorToken: string | null;
  event: HybridSearchCloudEvent;
}

export interface CheckpointMutationResult {
  checkpoint: SearchSyncCheckpointRecord;
  idempotencyReplay: boolean;
  event: HybridSearchCloudEvent;
}

export interface CheckpointDeleteResult {
  deleted: boolean;
  id: string;
  teamId: string;
  indexName: string;
  event: HybridSearchCloudEvent;
}

export class HybridSearchError extends Error {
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
    this.name = "HybridSearchError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}
