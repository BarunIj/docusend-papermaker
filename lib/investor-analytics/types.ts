export type AnalyticsSessionStatus =
  | "ACTIVE"
  | "COMPLETED"
  | "DEGRADED_FALLBACK";

export interface InvestorAnalyticsSessionRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  linkId: string;
  viewerHash: string;
  totalPages: number;
  totalDwellMs: number;
  completionRate: number;
  status: AnalyticsSessionStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface InvestorPageDwellEventRecord {
  id: string;
  teamId: string;
  sessionId: string;
  pageNumber: number;
  dwellMs: number;
  serverLatency: number;
  auditChecksum: string;
  recordedAt: Date;
}

export interface CreateAnalyticsSessionInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  linkId: string;
  viewerIdentifier: string;
  totalPages: number;
  createdByUserId: string;
}

export interface RecordPageDwellInput {
  teamId: string;
  sessionId: string;
  expectedVersion: number;
  pageNumber: number;
  enteredAtMs: number;
  exitedAtMs: number;
}

export interface PageHeatmapEntry {
  pageNumber: number;
  totalDwellMs: number;
  visitCount: number;
}

export interface AnalyticsDegradedEnvelope {
  code: "OWN03_PROVIDER_UNAVAILABLE";
  retryable: true;
  degraded_fallback_used: true;
  correlation_id: string;
}

export class InvestorAnalyticsError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.name = "InvestorAnalyticsError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}
