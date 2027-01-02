import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_ID = "R35-F63" as const;

export const PAGE_ANCHORED_QA_EVENT_TYPE =
  "com.signet.r35.inline_page_anchored_q_a_bidder_isolated_threads.v1" as const;

export const PAGE_ANCHORED_QA_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/page-anchored-qa" as const;

export const QA_THREAD_STATUSES = [
  "OPEN",
  "ANSWERED",
  "ESCALATED",
  "CLOSED",
  "DEGRADED",
] as const;

export type QaThreadStatus = (typeof QA_THREAD_STATUSES)[number];

export type AnchorResolutionMode =
  | "COORDINATE"
  | "TEXT_QUOTE_FALLBACK"
  | "DEGRADED";

export interface AnchorCoordinates {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnchorTextQuote {
  exact: string;
  prefix?: string;
  suffix?: string;
}

export interface PageAnchorInput {
  coordinates?: AnchorCoordinates | null;
  textQuote?: AnchorTextQuote | null;
}

export interface ResolvedPageAnchor {
  resolutionMode: AnchorResolutionMode;
  coordinates: AnchorCoordinates | null;
  textQuote: AnchorTextQuote | null;
  fallbackUsed: boolean;
  matchedOffset?: number | null;
}

export interface QaThreadRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  bidderGroupId: string;
  pageNumber: number;
  anchorJson: Record<string, unknown>;
  questionText: string;
  status: QaThreadStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateQaThreadInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  bidderGroupId: string;
  pageNumber: number;
  anchor: PageAnchorInput;
  questionText: string;
  pageText?: string;
  metadata?: Record<string, unknown>;
}

export interface UpdateQaThreadInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  bidderGroupId?: string;
  status?: QaThreadStatus;
  questionText?: string;
  answerText?: string;
  anchor?: PageAnchorInput;
  pageText?: string;
  metadata?: Record<string, unknown>;
}

export interface ListQaThreadsQuery {
  teamId: string;
  documentId?: string;
  bidderGroupId?: string;
  pageNumber?: number;
  status?: QaThreadStatus;
  limit?: number;
}

export interface DeleteQaThreadInput {
  teamId: string;
  id: string;
  bidderGroupId?: string;
}

export interface QaThreadMutationResult {
  thread: QaThreadRecord;
  event: CloudEventEnvelope<Record<string, unknown>>;
  idempotentReplay: boolean;
  degraded: boolean;
}

export interface QaThreadDeleteResult {
  deletedId: string;
  teamId: string;
  bidderGroupId: string;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export class PageAnchoredQaError extends Error {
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
    this.name = "PageAnchoredQaError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
