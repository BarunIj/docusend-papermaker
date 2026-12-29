export type WatermarkPolicyStatus = "ACTIVE" | "PAUSED" | "ARCHIVED";

export type FenceAction = "ALLOW" | "WARN_BLUR" | "HARD_FENCE";

export type WatermarkErrorCode =
  | "VALIDATION_ERROR"
  | "POLICY_NOT_FOUND"
  | "VERSION_CONFLICT"
  | "TAMPERED_PAYLOAD"
  | "INVALID_SIGNATURE"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "OWN03_PROVIDER_UNAVAILABLE"
  | "INTERNAL_ERROR";

export interface WatermarkErrorOptions {
  code: WatermarkErrorCode;
  httpStatus: number;
  message: string;
  retryable?: boolean;
  correlationId?: string;
  details?: Record<string, unknown>;
}

export class WatermarkError extends Error {
  readonly code: WatermarkErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly correlationId: string | undefined;
  readonly details: Record<string, unknown> | undefined;

  constructor(options: WatermarkErrorOptions) {
    super(options.message);
    this.name = "WatermarkError";
    this.code = options.code;
    this.httpStatus = options.httpStatus;
    this.retryable = options.retryable ?? false;
    this.correlationId = options.correlationId;
    this.details = options.details;
  }
}

export interface DynamicWatermarkPolicyRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  templateText: string;
  opacity: number;
  rotationDeg: number;
  screenshotFenceEnabled: boolean;
  blurOnFocusLoss: boolean;
  status: WatermarkPolicyStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface WatermarkRenderAuditRecord {
  id: string;
  teamId: string;
  policyId: string;
  viewerHash: string;
  encryptedForensicPayload: string;
  forensicSignature: string;
  fenceRiskScore: number;
  degradedFallbackUsed: boolean;
  createdAt: Date;
}

export interface CreateWatermarkPolicyInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  templateText: string;
  opacity?: number;
  rotationDeg?: number;
  screenshotFenceEnabled?: boolean;
  blurOnFocusLoss?: boolean;
  status?: WatermarkPolicyStatus;
  payloadJson?: Record<string, unknown>;
  createdByUserId: string;
}

export interface CreateWatermarkPolicyResult {
  policy: DynamicWatermarkPolicyRecord;
  idempotentReplay: boolean;
}

export interface UpdateWatermarkPolicyInput {
  teamId: string;
  policyId: string;
  expectedVersion: number;
  templateText?: string;
  opacity?: number;
  rotationDeg?: number;
  screenshotFenceEnabled?: boolean;
  blurOnFocusLoss?: boolean;
  status?: WatermarkPolicyStatus;
  payloadJson?: Record<string, unknown>;
}

export interface ListWatermarkPoliciesOptions {
  documentId?: string;
  status?: WatermarkPolicyStatus;
  limit?: number;
}

export interface FenceSignals {
  screenCaptureApiDetected?: boolean;
  focusLostCount?: number;
  printAttempted?: boolean;
  devtoolsOpen?: boolean;
  headlessBrowser?: boolean;
  clipboardCopyAttempts?: number;
  viewportResizeBurst?: boolean;
}

export interface DegradedFallbackMetadata {
  code: "OWN03_PROVIDER_UNAVAILABLE";
  retryable: true;
  degraded_fallback_used: true;
  correlation_id: string;
}

export interface ForensicWatermarkPayload {
  policyId: string;
  teamId: string;
  documentId: string;
  viewerHash: string;
  sessionId: string;
  issuedAt: string;
  renderedText: string;
  opacity: number;
  rotationDeg: number;
  screenshotFenceEnabled: boolean;
  blurOnFocusLoss: boolean;
  fenceRiskScore: number;
  degradedFallbackUsed: boolean;
  mode: "DYNAMIC" | "STATIC_FALLBACK";
}

export interface RenderForensicWatermarkInput {
  teamId: string;
  policyId: string;
  viewerIdentity: string;
  sessionId?: string;
  signals?: FenceSignals;
  correlationId?: string;
}

export interface RenderedForensicWatermark {
  auditId: string;
  policyId: string;
  teamId: string;
  documentId: string;
  viewerHash: string;
  renderedText: string;
  opacity: number;
  rotationDeg: number;
  screenshotFenceEnabled: boolean;
  blurOnFocusLoss: boolean;
  encryptedForensicPayload: string;
  forensicSignature: string;
  fenceRiskScore: number;
  fenceAction: FenceAction;
  evaluationLatencyMs: number;
  degradedFallbackUsed: boolean;
  degradedMetadata?: DegradedFallbackMetadata;
  createdAt: Date;
}

export interface VerifyForensicWatermarkInput {
  teamId: string;
  policyId: string;
  viewerHash: string;
  encryptedForensicPayload: string;
  forensicSignature: string;
}

export interface VerifyForensicWatermarkResult {
  valid: true;
  payload: ForensicWatermarkPayload;
}

export interface DeleteWatermarkPolicyResult {
  deleted: boolean;
  policyId: string;
  deletedAuditCount: number;
}
