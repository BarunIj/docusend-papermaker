export const FEATURE_ID = "R35-F48" as const;

export const EVENT_TYPE =
  "com.signet.r35.smart_folder_auto_classification_numbered_indexer.v1" as const;

export const EVENT_SOURCE =
  "/api/v2/docusend_papermaker/smart-folder-indexer" as const;

export const SLA_MAX_SECS_PER_500_FILES = 60 as const;

export const INDEX_BATCH_STATUSES = [
  "STAGED",
  "PUBLISHED",
  "REJECTED",
  "DEGRADED",
] as const;

export type IndexBatchStatus = (typeof INDEX_BATCH_STATUSES)[number];

export interface UnstructuredFileInput {
  originalFilename: string;
  relativePath?: string;
  mimeType?: string;
  sizeBytes?: number;
  categoryHint?: string;
}

export interface NumberedTreeEntry {
  indexNumber: string;
  category: string;
  categoryIndex: number;
  subfolderIndex: number;
  fileIndex: number;
  folderPath: string;
  originalFilename: string;
  displayName: string;
  mimeType?: string;
  sizeBytes?: number;
}

export interface NumberedTreeFolder {
  indexNumber: string;
  name: string;
  fileCount: number;
}

export interface NumberedIndexTree {
  featureId: typeof FEATURE_ID;
  dataroomId: string;
  folders: NumberedTreeFolder[];
  entries: NumberedTreeEntry[];
  totalFiles: number;
  preservedOriginalFilenames: boolean;
  slaBudgetSecs: number;
  processingSecs: number;
  slaCompliant: boolean;
  generatedAt: string;
}

export interface SmartFolderIndexBatchRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  fileCount: number;
  numberedTreeJson: NumberedIndexTree;
  processingSecs: number;
  status: IndexBatchStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateIndexBatchInput {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  files: UnstructuredFileInput[];
  processingSecs?: number;
  createdByUserId: string;
}

export interface UpdateIndexBatchStatusInput {
  teamId: string;
  id: string;
  status: IndexBatchStatus;
  expectedVersion: number;
  note?: string;
}

export interface ListIndexBatchesInput {
  teamId: string;
  dataroomId?: string;
  status?: IndexBatchStatus;
  limit: number;
}

export class SmartFolderIndexerError extends Error {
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
    this.name = "SmartFolderIndexerError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
