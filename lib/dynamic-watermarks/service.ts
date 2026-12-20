import { randomUUID } from "node:crypto";
import { resolveSigningSecret } from "../api/v2/docusend-env";
import {
  buildForensicSigningInput,
  computePolicyChecksum,
  decryptForensicPayload,
  encryptForensicPayload,
  hashViewerIdentity,
  signForensicWatermark,
  verifyForensicWatermark,
} from "./crypto";
import {
  type DynamicWatermarkRepository,
  PrismaDynamicWatermarkRepository,
} from "./repository";
import {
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
  type WatermarkPolicyStatus,
  type WatermarkRenderAuditRecord,
} from "./types";

const ALLOWED_STATUSES: ReadonlySet<WatermarkPolicyStatus> = new Set([
  "ACTIVE",
  "PAUSED",
  "ARCHIVED",
]);

export type FenceRiskScorer = (
  signals: FenceSignals,
) => Promise<number> | number;

export interface DynamicWatermarkServiceOptions {
  repository?: DynamicWatermarkRepository;
  signingSecret?: string;
  fenceScorer?: FenceRiskScorer;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTo4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function scoreScreenshotFenceRisk(signals: FenceSignals): number {
  let logit = -2.2;
  if (signals.screenCaptureApiDetected) {
    logit += 3.1;
  }
  if (signals.printAttempted) {
    logit += 2.2;
  }
  if (signals.devtoolsOpen) {
    logit += 1.6;
  }
  if (signals.headlessBrowser) {
    logit += 2.4;
  }
  if (signals.viewportResizeBurst) {
    logit += 0.9;
  }
  const focusLost = Math.max(0, Math.min(10, signals.focusLostCount ?? 0));
  logit += focusLost * 0.35;
  const clipboardCopies = Math.max(
    0,
    Math.min(10, signals.clipboardCopyAttempts ?? 0),
  );
  logit += clipboardCopies * 0.4;

  const probability = 1 / (1 + Math.exp(-logit));
  return roundTo4(clamp(probability, 0, 1));
}

function resolveFenceAction(
  riskScore: number,
  screenshotFenceEnabled: boolean,
  blurOnFocusLoss: boolean,
): FenceAction {
  if (!screenshotFenceEnabled) {
    return "ALLOW";
  }
  if (riskScore >= 0.75) {
    return "HARD_FENCE";
  }
  if (riskScore >= 0.4 && blurOnFocusLoss) {
    return "WARN_BLUR";
  }
  return "ALLOW";
}

function validateOpacity(opacity: number): void {
  if (
    typeof opacity !== "number" ||
    Number.isNaN(opacity) ||
    opacity < 0.05 ||
    opacity > 1
  ) {
    throw new WatermarkError({
      code: "VALIDATION_ERROR",
      httpStatus: 400,
      message: "opacity must be a number between 0.05 and 1.0",
    });
  }
}

function validateRotation(rotationDeg: number): void {
  if (
    typeof rotationDeg !== "number" ||
    !Number.isInteger(rotationDeg) ||
    rotationDeg < -90 ||
    rotationDeg > 90
  ) {
    throw new WatermarkError({
      code: "VALIDATION_ERROR",
      httpStatus: 400,
      message: "rotationDeg must be an integer between -90 and 90",
    });
  }
}

function validateStatus(status: WatermarkPolicyStatus): void {
  if (!ALLOWED_STATUSES.has(status)) {
    throw new WatermarkError({
      code: "VALIDATION_ERROR",
      httpStatus: 400,
      message: `Invalid policy status: ${String(status)}`,
    });
  }
}

function renderTemplateText(
  templateText: string,
  params: {
    viewerHashShort: string;
    documentId: string;
    issuedAtIso: string;
    staticFallback: boolean;
  },
): string {
  if (params.staticFallback) {
    return `CONFIDENTIAL | DOC:${params.documentId} | REF:${params.viewerHashShort}`;
  }
  return templateText
    .replace(/\{\{\s*viewer_hash\s*\}\}/gi, params.viewerHashShort)
    .replace(/\{\{\s*document_id\s*\}\}/gi, params.documentId)
    .replace(/\{\{\s*timestamp\s*\}\}/gi, params.issuedAtIso);
}

export class DynamicWatermarkService {
  private readonly repository: DynamicWatermarkRepository;
  private readonly signingSecret: string;
  private readonly fenceScorer: FenceRiskScorer;
  private readonly degradedTenants: Set<string>;

  constructor(options?: DynamicWatermarkServiceOptions) {
    this.repository =
      options?.repository ?? new PrismaDynamicWatermarkRepository();
    this.signingSecret =
      options?.signingSecret ??
      resolveSigningSecret([
        "DOCUSEND_WATERMARK_SECRET",
        "DOCUSEND_SIGNING_SECRET",
        "NEXTAUTH_SECRET",
      ]);
    this.fenceScorer = options?.fenceScorer ?? scoreScreenshotFenceRisk;
    this.degradedTenants = new Set<string>();
  }

  setTenantDegradedMode(teamId: string, degraded: boolean): void {
    const normalized = teamId.trim();
    if (!normalized) {
      throw new WatermarkError({
        code: "VALIDATION_ERROR",
        httpStatus: 400,
        message: "teamId is required",
      });
    }
    if (degraded) {
      this.degradedTenants.add(normalized);
    } else {
      this.degradedTenants.delete(normalized);
    }
  }

  isTenantDegraded(teamId: string): boolean {
    return this.degradedTenants.has(teamId.trim());
  }

  async createPolicy(
    input: CreateWatermarkPolicyInput,
  ): Promise<CreateWatermarkPolicyResult> {
    const teamId = input.teamId?.trim();
    const idempotencyKey = input.idempotencyKey?.trim();
    const documentId = input.documentId?.trim();
    const templateText = input.templateText?.trim();
    const createdByUserId = input.createdByUserId?.trim();

    if (
      !teamId ||
      !idempotencyKey ||
      !documentId ||
      !templateText ||
      !createdByUserId
    ) {
      throw new WatermarkError({
        code: "VALIDATION_ERROR",
        httpStatus: 400,
        message:
          "teamId, idempotencyKey, documentId, templateText, and createdByUserId are required",
      });
    }

    const opacity = input.opacity ?? 0.25;
    const rotationDeg = input.rotationDeg ?? -35;
    const screenshotFenceEnabled = input.screenshotFenceEnabled ?? true;
    const blurOnFocusLoss = input.blurOnFocusLoss ?? true;
    const status: WatermarkPolicyStatus = input.status ?? "ACTIVE";
    const payloadJson = input.payloadJson ?? {};

    validateOpacity(opacity);
    validateRotation(rotationDeg);
    validateStatus(status);

    const existing = await this.repository.findByIdempotencyKey(
      teamId,
      idempotencyKey,
    );
    if (existing) {
      return { policy: existing, idempotentReplay: true };
    }

    const auditChecksum = computePolicyChecksum({
      teamId,
      documentId,
      templateText,
      opacity,
      rotationDeg,
      screenshotFenceEnabled,
      blurOnFocusLoss,
      status,
      payloadJson,
    });

    const policy = await this.repository.createPolicy({
      teamId,
      idempotencyKey,
      documentId,
      templateText,
      opacity,
      rotationDeg,
      screenshotFenceEnabled,
      blurOnFocusLoss,
      status,
      auditChecksum,
      payloadJson,
      createdByUserId,
    });

    return { policy, idempotentReplay: false };
  }

  async getPolicy(
    teamId: string,
    policyId: string,
  ): Promise<DynamicWatermarkPolicyRecord> {
    const policy = await this.repository.getPolicy(teamId, policyId);
    if (!policy) {
      throw new WatermarkError({
        code: "POLICY_NOT_FOUND",
        httpStatus: 404,
        message: `Dynamic watermark policy not found for team`,
      });
    }
    return policy;
  }

  async listPolicies(
    teamId: string,
    options?: ListWatermarkPoliciesOptions,
  ): Promise<DynamicWatermarkPolicyRecord[]> {
    return this.repository.listPolicies(teamId, options);
  }

  async updatePolicy(
    input: UpdateWatermarkPolicyInput,
  ): Promise<DynamicWatermarkPolicyRecord> {
    if (
      typeof input.expectedVersion !== "number" ||
      !Number.isInteger(input.expectedVersion) ||
      input.expectedVersion < 1
    ) {
      throw new WatermarkError({
        code: "VALIDATION_ERROR",
        httpStatus: 400,
        message: "expectedVersion must be a positive integer",
      });
    }

    const current = await this.repository.getPolicy(
      input.teamId,
      input.policyId,
    );
    if (!current) {
      throw new WatermarkError({
        code: "POLICY_NOT_FOUND",
        httpStatus: 404,
        message: "Dynamic watermark policy not found for team",
      });
    }

    const templateText =
      input.templateText !== undefined
        ? input.templateText.trim()
        : current.templateText;
    if (!templateText) {
      throw new WatermarkError({
        code: "VALIDATION_ERROR",
        httpStatus: 400,
        message: "templateText cannot be empty",
      });
    }

    const opacity = input.opacity ?? current.opacity;
    const rotationDeg = input.rotationDeg ?? current.rotationDeg;
    const screenshotFenceEnabled =
      input.screenshotFenceEnabled ?? current.screenshotFenceEnabled;
    const blurOnFocusLoss = input.blurOnFocusLoss ?? current.blurOnFocusLoss;
    const status = input.status ?? current.status;
    const payloadJson = input.payloadJson ?? current.payloadJson;

    validateOpacity(opacity);
    validateRotation(rotationDeg);
    validateStatus(status);

    const auditChecksum = computePolicyChecksum({
      teamId: current.teamId,
      documentId: current.documentId,
      templateText,
      opacity,
      rotationDeg,
      screenshotFenceEnabled,
      blurOnFocusLoss,
      status,
      payloadJson,
    });

    const result = await this.repository.updatePolicyWithVersionCheck({
      teamId: input.teamId,
      policyId: input.policyId,
      expectedVersion: input.expectedVersion,
      templateText,
      opacity,
      rotationDeg,
      screenshotFenceEnabled,
      blurOnFocusLoss,
      status,
      auditChecksum,
      payloadJson,
    });

    if (result.outcome === "NOT_FOUND") {
      throw new WatermarkError({
        code: "POLICY_NOT_FOUND",
        httpStatus: 404,
        message: "Dynamic watermark policy not found for team",
      });
    }

    if (result.outcome === "VERSION_CONFLICT") {
      throw new WatermarkError({
        code: "VERSION_CONFLICT",
        httpStatus: 409,
        message: `Optimistic lock conflict: expected version ${input.expectedVersion}, current version is ${result.currentVersion}`,
        details: {
          expectedVersion: input.expectedVersion,
          currentVersion: result.currentVersion,
        },
      });
    }

    return result.policy;
  }

  async renderForensicWatermark(
    input: RenderForensicWatermarkInput,
  ): Promise<RenderedForensicWatermark> {
    const startMs = performance.now();
    const policy = await this.getPolicy(input.teamId, input.policyId);
    const viewerHash = hashViewerIdentity(input.viewerIdentity, input.teamId);
    const sessionId = input.sessionId?.trim() || `sess_${randomUUID()}`;
    const correlationId = input.correlationId?.trim() || `corr_${randomUUID()}`;
    const issuedAt = new Date().toISOString();

    let degradedFallbackUsed = false;
    let degradedMetadata: DegradedFallbackMetadata | undefined;
    let fenceRiskScore: number;

    if (this.degradedTenants.has(input.teamId)) {
      degradedFallbackUsed = true;
      fenceRiskScore = 0.75;
      degradedMetadata = {
        code: "OWN03_PROVIDER_UNAVAILABLE",
        retryable: true,
        degraded_fallback_used: true,
        correlation_id: correlationId,
      };
    } else {
      try {
        const rawScore = await this.fenceScorer(input.signals ?? {});
        fenceRiskScore = roundTo4(clamp(rawScore, 0, 1));
      } catch {
        degradedFallbackUsed = true;
        fenceRiskScore = 0.75;
        degradedMetadata = {
          code: "OWN03_PROVIDER_UNAVAILABLE",
          retryable: true,
          degraded_fallback_used: true,
          correlation_id: correlationId,
        };
      }
    }

    const renderedText = renderTemplateText(policy.templateText, {
      viewerHashShort: viewerHash.slice(0, 12),
      documentId: policy.documentId,
      issuedAtIso: issuedAt,
      staticFallback: degradedFallbackUsed,
    });

    const forensicPayload: ForensicWatermarkPayload = {
      policyId: policy.id,
      teamId: policy.teamId,
      documentId: policy.documentId,
      viewerHash,
      sessionId,
      issuedAt,
      renderedText,
      opacity: degradedFallbackUsed
        ? Math.max(policy.opacity, 0.3)
        : policy.opacity,
      rotationDeg: policy.rotationDeg,
      screenshotFenceEnabled: policy.screenshotFenceEnabled,
      blurOnFocusLoss: policy.blurOnFocusLoss,
      fenceRiskScore,
      degradedFallbackUsed,
      mode: degradedFallbackUsed ? "STATIC_FALLBACK" : "DYNAMIC",
    };

    const encryptedForensicPayload = encryptForensicPayload(
      JSON.stringify(forensicPayload),
      this.signingSecret,
    );

    const signingInput = buildForensicSigningInput({
      teamId: policy.teamId,
      policyId: policy.id,
      viewerHash,
      encryptedForensicPayload,
    });
    const forensicSignature = signForensicWatermark(
      signingInput,
      this.signingSecret,
    );

    const audit = await this.repository.recordRenderAudit({
      teamId: policy.teamId,
      policyId: policy.id,
      viewerHash,
      encryptedForensicPayload,
      forensicSignature,
      fenceRiskScore,
      degradedFallbackUsed,
    });

    const evaluationLatencyMs = roundTo4(
      Math.max(0, performance.now() - startMs),
    );
    const fenceAction = resolveFenceAction(
      fenceRiskScore,
      policy.screenshotFenceEnabled,
      policy.blurOnFocusLoss,
    );

    return {
      auditId: audit.id,
      policyId: policy.id,
      teamId: policy.teamId,
      documentId: policy.documentId,
      viewerHash,
      renderedText,
      opacity: forensicPayload.opacity,
      rotationDeg: policy.rotationDeg,
      screenshotFenceEnabled: policy.screenshotFenceEnabled,
      blurOnFocusLoss: policy.blurOnFocusLoss,
      encryptedForensicPayload,
      forensicSignature,
      fenceRiskScore,
      fenceAction,
      evaluationLatencyMs,
      degradedFallbackUsed,
      ...(degradedMetadata ? { degradedMetadata } : {}),
      createdAt: audit.createdAt,
    };
  }

  verifyRenderedWatermark(
    input: VerifyForensicWatermarkInput,
  ): VerifyForensicWatermarkResult {
    const signingInput = buildForensicSigningInput({
      teamId: input.teamId,
      policyId: input.policyId,
      viewerHash: input.viewerHash,
      encryptedForensicPayload: input.encryptedForensicPayload,
    });

    const signatureValid = verifyForensicWatermark(
      signingInput,
      input.forensicSignature,
      this.signingSecret,
    );
    if (!signatureValid) {
      throw new WatermarkError({
        code: "INVALID_SIGNATURE",
        httpStatus: 400,
        message: "Forensic watermark HMAC-SHA256 signature verification failed",
      });
    }

    const decrypted = decryptForensicPayload(
      input.encryptedForensicPayload,
      this.signingSecret,
    );

    let payload: ForensicWatermarkPayload;
    try {
      payload = JSON.parse(decrypted) as ForensicWatermarkPayload;
    } catch {
      throw new WatermarkError({
        code: "TAMPERED_PAYLOAD",
        httpStatus: 400,
        message: "Decrypted forensic watermark payload is not valid JSON",
      });
    }

    if (
      payload.teamId !== input.teamId ||
      payload.policyId !== input.policyId ||
      payload.viewerHash !== input.viewerHash
    ) {
      throw new WatermarkError({
        code: "TAMPERED_PAYLOAD",
        httpStatus: 400,
        message: "Forensic watermark payload binding mismatch",
      });
    }

    return { valid: true, payload };
  }

  async listRenderAudits(
    teamId: string,
    policyId: string,
    limit = 100,
  ): Promise<WatermarkRenderAuditRecord[]> {
    await this.getPolicy(teamId, policyId);
    return this.repository.listRenderAudits(teamId, policyId, limit);
  }

  async deletePolicy(
    teamId: string,
    policyId: string,
  ): Promise<DeleteWatermarkPolicyResult> {
    const result = await this.repository.deletePolicyCascade(teamId, policyId);
    if (!result.deleted) {
      throw new WatermarkError({
        code: "POLICY_NOT_FOUND",
        httpStatus: 404,
        message: "Dynamic watermark policy not found for team",
      });
    }
    return {
      deleted: true,
      policyId,
      deletedAuditCount: result.deletedAuditCount,
    };
  }
}
