export const DILIGENCE_QA_TRIAGE_FEATURE_ID = "R35-F41" as const;
export const DILIGENCE_QA_TRIAGE_EVENT_TYPE =
  "com.signet.r35.ai_diligence_qa_auto_triage_citation_router.v1" as const;
export const DILIGENCE_QA_TRIAGE_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/diligence-qa-triage" as const;
export const DILIGENCE_QA_MEDIAN_SLA_MINS = 240 as const;

export type TriageStatus = "ANSWERED" | "ESCALATED" | "REJECTED" | "DEGRADED";

export interface PageCoordinateCitation {
  documentId: string;
  pageNumber: number;
  x: number;
  y: number;
  width: number;
  height: number;
  excerpt: string;
}

export interface DiligenceQaTriageRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  bidderGroupId: string;
  questionText: string;
  extractiveAnswer: string;
  citationsJson: PageCoordinateCitation[];
  triageLatencyMins: number;
  status: TriageStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateDiligenceQaTriageInput {
  teamId: string;
  idempotencyKey: string;
  bidderGroupId: string;
  questionText: string;
  extractiveAnswer: string;
  citations: PageCoordinateCitation[];
  triageLatencyMins?: number;
  status?: TriageStatus;
  metadata?: Record<string, unknown>;
}

export interface UpdateDiligenceQaTriageInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  status?: TriageStatus;
  extractiveAnswer?: string;
  citations?: PageCoordinateCitation[];
  triageLatencyMins?: number;
  metadata?: Record<string, unknown>;
}

export interface ListDiligenceQaTriageFilter {
  teamId: string;
  bidderGroupId?: string;
  status?: TriageStatus;
}

export interface TriageSlaMetrics {
  totalCount: number;
  medianLatencyMins: number;
  slaThresholdMins: number;
  withinSla: boolean;
}

export class DiligenceQaTriageError extends Error {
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
    this.name = "DiligenceQaTriageError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}
