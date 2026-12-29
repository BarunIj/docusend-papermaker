export type VdrAiQaStatus =
  "COMPLETED" | "DEGRADED_COMPLETED" | "REJECTED_UNGROUNDED" | "ARCHIVED";

export interface VdrDocumentChunk {
  documentId: string;
  pageNumber: number;
  snippet: string;
  lexicalRank: number;
  vectorRank: number;
}

export interface VdrAiQaCitationRecord {
  id: string;
  queryId: string;
  teamId: string;
  documentId: string;
  pageNumber: number;
  snippet: string;
  rrfScore: number;
  createdAt: Date;
}

export interface VdrAiQaQueryRecord {
  id: string;
  teamId: string;
  dataroomId: string;
  idempotencyKey: string;
  question: string;
  answerText: string;
  citationCount: number;
  degradedMode: boolean;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
  citations?: VdrAiQaCitationRecord[];
}

export class VdrAiQaError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = "VdrAiQaError";
  }
}
