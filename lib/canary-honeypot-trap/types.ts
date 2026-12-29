export type CanaryHoneypotStatus =
  "ARMED" | "LEAK_DETECTED" | "RETIRED" | "DEGRADED";

export interface CanaryMicroVariant {
  slotIndex: number;
  phrase: string;
  nonMaterial: true;
}

export interface CanaryHoneypotTrapRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  buyerId: string;
  fingerprintHash: string;
  microVariantJson: unknown;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CanaryHoneypotCloudEvent<T = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: "com.signet.r35.canary_honeypot_document_leak_trap.v1";
  time: string;
  datacontenttype: "application/json";
  subject: string;
  data: T;
}

export class CanaryHoneypotTrapError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "CanaryHoneypotTrapError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
