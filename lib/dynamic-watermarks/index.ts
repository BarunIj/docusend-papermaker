export {
  buildForensicSigningInput,
  computePolicyChecksum,
  decryptForensicPayload,
  encryptForensicPayload,
  hashViewerIdentity,
  signForensicWatermark,
  verifyForensicWatermark,
} from "./crypto";

export {
  type CreatePolicyRepoInput,
  type CreateRenderAuditRepoInput,
  type DeletePolicyCascadeRepoResult,
  type DynamicWatermarkRepository,
  InMemoryDynamicWatermarkRepository,
  PrismaDynamicWatermarkRepository,
  type UpdatePolicyRepoInput,
  type UpdatePolicyRepoResult,
} from "./repository";

export {
  DynamicWatermarkService,
  type DynamicWatermarkServiceOptions,
  type FenceRiskScorer,
  scoreScreenshotFenceRisk,
} from "./service";

export {
  type CreateWatermarkPolicyInput,
  type CreateWatermarkPolicyResult,
  type DegradedFallbackMetadata,
  type DeleteWatermarkPolicyResult,
  type DynamicWatermarkPolicyRecord,
  type FenceAction,
  type FenceSignals,
  type ForensicWatermarkPayload,
  type ListWatermarkPoliciesOptions,
  type RenderForensicWatermarkInput,
  type RenderedForensicWatermark,
  type UpdateWatermarkPolicyInput,
  type VerifyForensicWatermarkInput,
  type VerifyForensicWatermarkResult,
  WatermarkError,
  type WatermarkErrorCode,
  type WatermarkErrorOptions,
  type WatermarkPolicyStatus,
  type WatermarkRenderAuditRecord,
} from "./types";
