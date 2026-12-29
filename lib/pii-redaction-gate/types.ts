export const PII_REDACTION_GATE_FEATURE_ID = "R35-F54" as const;

export const PII_REDACTION_GATE_EVENT_TYPE =
  "com.signet.r35.automated_pii_mnpi_pre_publish_redaction_gate.v1" as const;

export const PII_REDACTION_GATE_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/pii-redaction-gate" as const;

export type PiiRedactionGateStatus =
  "BLOCKED" | "APPROVED" | "ALLOWLISTED" | "DEGRADED";

export type PiiFindingCategory = "SSN" | "EMAIL" | "PAYMENT_CARD" | "MNPI";

export interface PiiFinding {
  id: string;
  category: PiiFindingCategory;
  ruleId: string;
  maskedMatch: string;
  startIndex: number;
  endIndex: number;
  allowlisted: boolean;
  reason?: string;
}

export interface PiiRedactionGateRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  findingsCount: number;
  findingsJson: PiiFinding[];
  status: PiiRedactionGateStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateScanInput {
  documentId: string;
  idempotencyKey: string;
  content: string;
  allowlist?: string[];
  metadata?: Record<string, unknown>;
}

export interface UpdateScanStatusInput {
  id: string;
  expectedVersion: number;
  status: PiiRedactionGateStatus;
  reason?: string;
}

export interface ListScansInput {
  documentId?: string;
  status?: PiiRedactionGateStatus;
  limit?: number;
}

export interface PiiRedactionGateAuditEnvelope {
  featureId: typeof PII_REDACTION_GATE_FEATURE_ID;
  teamId: string;
  documentId: string;
  idempotencyKey: string;
  findingsCount: number;
  status: PiiRedactionGateStatus;
  version: number;
  createdByUserId: string;
}

export interface PiiRedactionGateErrorShape {
  httpStatus: number;
  code: string;
  message: string;
  retryAfterSec?: number;
}

export class PiiRedactionGateError extends Error {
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
    this.name = "PiiRedactionGateError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
