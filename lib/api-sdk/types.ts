export type ApiSdkStatus = "ACTIVE" | "ROTATED" | "REVOKED" | "DEGRADED";

export type SdkLanguage = "typescript" | "python" | "go" | "java" | "rust";

export interface ApiKeyGrantRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  keyPrefix: string;
  keyHash: string;
  sdkLanguage: string;
  contractVersion: string;
  scopesJson: unknown;
  expiresAt: Date | null;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ApiSdkCloudEvent<T = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: "com.signet.r35.frozen_v1_0_openapi_grpc_typed_client_sdks.v1";
  time: string;
  datacontenttype: "application/json";
  subject: string;
  data: T;
}

export class ApiSdkError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "ApiSdkError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
