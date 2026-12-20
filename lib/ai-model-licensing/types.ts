export const DEPLOYMENT_TIERS = [
  "BUDGET_A40",
  "BALANCED_L40S",
  "ENTERPRISE_H100",
] as const;

export type DeploymentTier = (typeof DEPLOYMENT_TIERS)[number];

export interface DeploymentTierSpec {
  tier: DeploymentTier;
  gpuModel: string;
  hourlyRateUsd: number;
  maxVramGb: number;
  defaultDocsPerHour: number;
}

export const DEPLOYMENT_TIER_SPECS: Record<DeploymentTier, DeploymentTierSpec> =
  {
    BUDGET_A40: {
      tier: "BUDGET_A40",
      gpuModel: "NVIDIA A40",
      hourlyRateUsd: 0.59,
      maxVramGb: 48,
      defaultDocsPerHour: 1200,
    },
    BALANCED_L40S: {
      tier: "BALANCED_L40S",
      gpuModel: "NVIDIA L40S",
      hourlyRateUsd: 1.09,
      maxVramGb: 48,
      defaultDocsPerHour: 2800,
    },
    ENTERPRISE_H100: {
      tier: "ENTERPRISE_H100",
      gpuModel: "NVIDIA H100 SXM",
      hourlyRateUsd: 2.89,
      maxVramGb: 80,
      defaultDocsPerHour: 7500,
    },
  };

export const APPROVED_LICENSES = [
  "Apache-2.0",
  "MIT",
  "Prior-Labs-Commercial",
] as const;

export type ApprovedLicense = (typeof APPROVED_LICENSES)[number];

export const AUDIT_STATUSES = [
  "APPROVED",
  "QUARANTINED",
  "UNDER_REVIEW",
  "RETIRED",
] as const;

export type AuditStatus = (typeof AUDIT_STATUSES)[number];

export const MODEL_MODALITIES = [
  "VISION_DOCUMENT",
  "TEXT_REASONING",
  "TEXT_EXTRACTION",
  "EMBEDDING",
  "TABULAR_CLASSIFICATION",
  "SAFETY_GUARDRAIL",
  "RERANKER",
  "OCR",
] as const;

export type ModelModality = (typeof MODEL_MODALITIES)[number];

export interface CatalogModelSpec {
  modelId: string;
  modality: ModelModality;
  weightLicense: string;
  vramGb: number;
  commercialSafe: boolean;
  notes: string;
}

export const APPROVED_MODEL_CATALOG: CatalogModelSpec[] = [
  {
    modelId: "Granite-Docling-V2-2B",
    modality: "VISION_DOCUMENT",
    weightLicense: "Apache-2.0",
    vramGb: 8,
    commercialSafe: true,
    notes: "Document parsing and layout understanding.",
  },
  {
    modelId: "Qwen3-30B-A3B",
    modality: "TEXT_REASONING",
    weightLicense: "Apache-2.0",
    vramGb: 24,
    commercialSafe: true,
    notes: "MoE reasoning model with 3B active parameters.",
  },
  {
    modelId: "Qwen3.5-4B",
    modality: "TEXT_EXTRACTION",
    weightLicense: "Apache-2.0",
    vramGb: 10,
    commercialSafe: true,
    notes: "Compact structured extraction model.",
  },
  {
    modelId: "Qwen3-Embedding-0.6B",
    modality: "EMBEDDING",
    weightLicense: "Apache-2.0",
    vramGb: 2,
    commercialSafe: true,
    notes: "Dense retrieval embedding model.",
  },
  {
    modelId: "LightGBM",
    modality: "TABULAR_CLASSIFICATION",
    weightLicense: "MIT",
    vramGb: 1,
    commercialSafe: true,
    notes: "Gradient-boosted decision trees for tabular data.",
  },
  {
    modelId: "Qwen3Guard-Stream",
    modality: "SAFETY_GUARDRAIL",
    weightLicense: "Apache-2.0",
    vramGb: 6,
    commercialSafe: true,
    notes: "Streaming safety guardrail classifier.",
  },
];

export const QUARANTINED_LICENSE_PATTERN =
  /CC-BY-NC|NON-COMMERCIAL|OPENRAIL-M-2M/i;

export const QUARANTINED_MODEL_PATTERNS: Array<{
  pattern: RegExp;
  reason: string;
}> = [
  {
    pattern: /^tabpfn[-\s]?(2\.5|2\.6|2\.7|2\.8|2\.9|3(\.[0-5])?)\b/i,
    reason:
      "TabPFN-2.5 through 3.5 weights carry non-commercial restrictions; use LightGBM or Prior-Labs-Commercial license.",
  },
  {
    pattern: /^jina-reranker-v3\.5$/i,
    reason:
      "Jina-Reranker-v3.5 is licensed under CC-BY-NC-4.0 (non-commercial).",
  },
  {
    pattern: /^chandra-ocr$/i,
    reason:
      "Chandra-OCR is licensed under OpenRAIL-M-2M-Cap (revenue/usage cap trap).",
  },
];

export type JsonValue =
  string | number | boolean | null | { [key: string]: JsonValue } | JsonValue[];

export type JsonObject = { [key: string]: JsonValue };

export interface AiModelLicenseAuditRecord {
  id: string;
  teamId: string;
  modelId: string;
  modality: string;
  weightLicense: string;
  commercialSafe: boolean;
  deploymentTier: string;
  vramGb: number;
  costPer1kDocsUsd: number;
  grossMarginPct: number;
  status: string;
  auditDigestHex: string;
  auditMetadataJson: JsonObject;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AiModelLicenseUsageEventRecord {
  id: string;
  teamId: string;
  auditId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: JsonObject;
  createdAt: Date;
}

export interface CreateAuditInput {
  modelId: string;
  modality: string;
  weightLicense: string;
  deploymentTier: DeploymentTier;
  vramGb: number;
  docsPerHour?: number;
  pricePer1kDocsUsd?: number;
  auditMetadataJson?: JsonObject;
}

export interface UpdateAuditInput {
  id: string;
  expectedVersion: number;
  modelId?: string;
  modality?: string;
  weightLicense?: string;
  deploymentTier?: DeploymentTier;
  vramGb?: number;
  status?: AuditStatus;
  docsPerHour?: number;
  pricePer1kDocsUsd?: number;
  auditMetadataJson?: JsonObject;
}

export interface LicenseEvaluationResult {
  commercialSafe: boolean;
  quarantined: boolean;
  normalizedLicense: string;
  reason: string;
  matchedRule: string | null;
}

export interface UnitEconomicsResult {
  deploymentTier: DeploymentTier;
  gpuModel: string;
  hourlyRateUsd: number;
  docsPerHour: number;
  pricePer1kDocsUsd: number;
  costPer1kDocsUsd: number;
  grossMarginPct: number;
}

export interface TenantHealthStatus {
  teamId: string;
  degraded: boolean;
  circuitState: "CLOSED" | "OPEN";
  recentFailures: number;
  availableTokens: number;
}

export class AiModelLicensingError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly details?: JsonObject;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    details?: JsonObject,
  ) {
    super(message);
    this.name = "AiModelLicensingError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}

export class EnvConfigError extends AiModelLicensingError {
  constructor(message: string) {
    super(500, "ENV_CONFIG_ERROR", message);
    this.name = "EnvConfigError";
  }
}

export class QuarantinedModelLicenseError extends AiModelLicensingError {
  constructor(message: string, details?: JsonObject) {
    super(403, "QUARANTINED_MODEL_LICENSE", message, details);
    this.name = "QuarantinedModelLicenseError";
  }
}

export class OptimisticLockError extends AiModelLicensingError {
  constructor(message: string, details?: JsonObject) {
    super(409, "OPTIMISTIC_LOCK_CONFLICT", message, details);
    this.name = "OptimisticLockError";
  }
}

export class RateLimitError extends AiModelLicensingError {
  public readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number) {
    super(429, "RATE_LIMIT_EXCEEDED", message, { retryAfterSeconds });
    this.name = "RateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class CircuitBreakerOpenError extends AiModelLicensingError {
  constructor(message: string, details?: JsonObject) {
    super(503, "CIRCUIT_BREAKER_OPEN", message, details);
    this.name = "CircuitBreakerOpenError";
  }
}

export class AuditNotFoundError extends AiModelLicensingError {
  constructor(auditId: string) {
    super(
      404,
      "AUDIT_NOT_FOUND",
      `AI model license audit "${auditId}" was not found.`,
    );
    this.name = "AuditNotFoundError";
  }
}

export class AuditValidationError extends AiModelLicensingError {
  constructor(message: string, details?: JsonObject) {
    super(400, "VALIDATION_ERROR", message, details);
    this.name = "AuditValidationError";
  }
}
