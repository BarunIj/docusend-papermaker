export const VDR_SEMANTIC_SEARCH_FEATURE_ID = "R35-F46" as const;

export const VDR_SEMANTIC_SEARCH_EVENT_TYPE =
  "com.signet.r35.semantic_vdr_search_cited_page_deep_linker.v1" as const;

export const VDR_SEMANTIC_SEARCH_EVENT_SOURCE =
  "urn:signet:docusend-papermaker:r35-f46:vdr-semantic-search" as const;

export const VDR_SEMANTIC_SEARCH_SLA_P95_MS = 250 as const;

export const VDR_SEARCH_STATUSES = [
  "INDEXED",
  "STALE",
  "REINDEXING",
  "DEGRADED",
] as const;

export type VdrSearchStatus = (typeof VDR_SEARCH_STATUSES)[number];

export interface MatchedBbox {
  documentId: string;
  folderId: string;
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  citationText?: string;
  score?: number;
  pdfJsDeepLink?: string;
}

export interface VdrSemanticSearchRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  queryText: string;
  matchedBboxJson: MatchedBbox;
  searchLatencyMs: number;
  status: VdrSearchStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateVdrSemanticSearchInput {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  queryText: string;
  matchedBbox: MatchedBbox;
  allowedFolderIds?: string[];
  searchLatencyMs?: number;
  status?: VdrSearchStatus;
  payloadJson?: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateVdrSemanticSearchStatusInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  status: VdrSearchStatus;
  searchLatencyMs?: number;
  matchedBbox?: MatchedBbox;
  allowedFolderIds?: string[];
  payloadJson?: Record<string, unknown>;
}

export interface ListVdrSemanticSearchInput {
  teamId: string;
  dataroomId?: string;
  status?: VdrSearchStatus;
  limit?: number;
}

export interface DeleteVdrSemanticSearchInput {
  id: string;
  teamId: string;
}

export class VdrSemanticSearchError extends Error {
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
    this.name = "VdrSemanticSearchError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
