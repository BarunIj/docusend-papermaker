export type PlatformBindingStatus =
  "CONNECTED" | "STANDALONE_FALLBACK" | "DEGRADED" | "DISCONNECTED";

export interface PlatformIntegrationBindingRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  platformId: string;
  bindingStatus: string;
  zedToken: string | null;
  hopOverheadMs: number;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PlatformIntegrationCloudEvent<T = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: "com.signet.r35.final_platform_integration_p2_signet_document_cl.v1";
  time: string;
  datacontenttype: "application/json";
  subject: string;
  data: T;
}

export class PlatformIntegrationError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "PlatformIntegrationError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
