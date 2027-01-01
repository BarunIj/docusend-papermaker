import {
  computeAuditDigestHex,
  computeUsageEventHash,
  DEFAULT_SIGNING_SECRET_ENV_KEYS,
  generateUuid,
  resolveSigningSecret,
} from "./crypto";
import type { AiModelLicensingRepository } from "./repository";
import {
  APPROVED_LICENSES,
  APPROVED_MODEL_CATALOG,
  AuditNotFoundError,
  AuditValidationError,
  CircuitBreakerOpenError,
  DEPLOYMENT_TIER_SPECS,
  OptimisticLockError,
  QUARANTINED_LICENSE_PATTERN,
  QUARANTINED_MODEL_PATTERNS,
  QuarantinedModelLicenseError,
  RateLimitError,
  type AiModelLicenseAuditRecord,
  type AiModelLicenseUsageEventRecord,
  type CreateAuditInput,
  type DeploymentTier,
  type JsonObject,
  type LicenseEvaluationResult,
  type TenantHealthStatus,
  type UnitEconomicsResult,
  type UpdateAuditInput,
} from "./types";

const DEFAULT_PRICE_PER_1K_DOCS_USD = 2.5;
const DEFAULT_RATE_LIMIT_CAPACITY = 20;
const DEFAULT_RATE_LIMIT_REFILL_PER_SEC = 2;
const DEFAULT_CIRCUIT_BREAKER_THRESHOLD = 5;
const DEFAULT_CIRCUIT_BREAKER_WINDOW_MS = 30_000;

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export interface AiModelLicensingServiceOptions {
  repository: AiModelLicensingRepository;
  env?: Record<string, string | undefined>;
  envKeys?: readonly string[];
  rateLimitCapacity?: number;
  rateLimitRefillPerSec?: number;
  circuitBreakerThreshold?: number;
  circuitBreakerWindowMs?: number;
  now?: () => number;
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function evaluateLicensePolicy(
  modelId: string,
  weightLicense: string,
): LicenseEvaluationResult {
  const trimmedModel = modelId.trim();
  const trimmedLicense = weightLicense.trim();

  if (!trimmedModel || !trimmedLicense) {
    throw new AuditValidationError("modelId and weightLicense are required.");
  }

  for (const trap of QUARANTINED_MODEL_PATTERNS) {
    if (trap.pattern.test(trimmedModel)) {
      return {
        commercialSafe: false,
        quarantined: true,
        normalizedLicense: trimmedLicense,
        reason: trap.reason,
        matchedRule: trap.pattern.source,
      };
    }
  }

  if (QUARANTINED_LICENSE_PATTERN.test(trimmedLicense)) {
    return {
      commercialSafe: false,
      quarantined: true,
      normalizedLicense: trimmedLicense,
      reason: `License "${trimmedLicense}" matches quarantined non-commercial or capped distribution rule.`,
      matchedRule: QUARANTINED_LICENSE_PATTERN.source,
    };
  }

  const matchedApproved = APPROVED_LICENSES.find(
    (allowed) => allowed.toLowerCase() === trimmedLicense.toLowerCase(),
  );

  if (matchedApproved) {
    return {
      commercialSafe: true,
      quarantined: false,
      normalizedLicense: matchedApproved,
      reason: `Approved commercial-safe license (${matchedApproved}).`,
      matchedRule: matchedApproved,
    };
  }

  return {
    commercialSafe: false,
    quarantined: true,
    normalizedLicense: trimmedLicense,
    reason: `License "${trimmedLicense}" is not on the commercial-safe allowlist (${APPROVED_LICENSES.join(", ")}).`,
    matchedRule: "UNAPPROVED_LICENSE_FAIL_CLOSED",
  };
}

export function calculateUnitEconomics(params: {
  deploymentTier: DeploymentTier;
  vramGb: number;
  docsPerHour?: number;
  pricePer1kDocsUsd?: number;
}): UnitEconomicsResult {
  const spec = DEPLOYMENT_TIER_SPECS[params.deploymentTier];
  if (!spec) {
    throw new AuditValidationError(
      `Unsupported deploymentTier: "${String(params.deploymentTier)}".`,
    );
  }
  if (!Number.isFinite(params.vramGb) || params.vramGb <= 0) {
    throw new AuditValidationError("vramGb must be a positive number.");
  }

  const docsPerHour = params.docsPerHour ?? spec.defaultDocsPerHour;
  if (!Number.isFinite(docsPerHour) || docsPerHour <= 0) {
    throw new AuditValidationError("docsPerHour must be a positive number.");
  }

  const pricePer1kDocsUsd =
    params.pricePer1kDocsUsd ?? DEFAULT_PRICE_PER_1K_DOCS_USD;
  if (!Number.isFinite(pricePer1kDocsUsd) || pricePer1kDocsUsd <= 0) {
    throw new AuditValidationError(
      "pricePer1kDocsUsd must be a positive number.",
    );
  }

  const rawCostPer1k = (spec.hourlyRateUsd / docsPerHour) * 1000;
  const costPer1kDocsUsd = roundTo(rawCostPer1k, 4);
  const grossMarginPct = roundTo(
    ((pricePer1kDocsUsd - costPer1kDocsUsd) / pricePer1kDocsUsd) * 100,
    2,
  );

  return {
    deploymentTier: spec.tier,
    gpuModel: spec.gpuModel,
    hourlyRateUsd: spec.hourlyRateUsd,
    docsPerHour,
    pricePer1kDocsUsd,
    costPer1kDocsUsd,
    grossMarginPct,
  };
}

export class AiModelLicensingService {
  private readonly repository: AiModelLicensingRepository;
  private readonly env?: Record<string, string | undefined>;
  private readonly envKeys: readonly string[];
  private readonly rateLimitCapacity: number;
  private readonly rateLimitRefillPerSec: number;
  private readonly circuitBreakerThreshold: number;
  private readonly circuitBreakerWindowMs: number;
  private readonly now: () => number;

  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly failureWindows = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();

  constructor(options: AiModelLicensingServiceOptions) {
    this.repository = options.repository;
    this.env = options.env;
    this.envKeys = options.envKeys ?? DEFAULT_SIGNING_SECRET_ENV_KEYS;
    this.rateLimitCapacity =
      options.rateLimitCapacity ?? DEFAULT_RATE_LIMIT_CAPACITY;
    this.rateLimitRefillPerSec =
      options.rateLimitRefillPerSec ?? DEFAULT_RATE_LIMIT_REFILL_PER_SEC;
    this.circuitBreakerThreshold =
      options.circuitBreakerThreshold ?? DEFAULT_CIRCUIT_BREAKER_THRESHOLD;
    this.circuitBreakerWindowMs =
      options.circuitBreakerWindowMs ?? DEFAULT_CIRCUIT_BREAKER_WINDOW_MS;
    this.now = options.now ?? (() => Date.now());
  }

  private getSigningSecret(): string {
    return resolveSigningSecret(this.envKeys, this.env ?? process.env);
  }

  private assertTenantNotRateLimited(teamId: string): void {
    const currentMs = this.now();
    const existing = this.buckets.get(teamId) ?? {
      tokens: this.rateLimitCapacity,
      lastRefillMs: currentMs,
    };

    const elapsedSec = Math.max(0, (currentMs - existing.lastRefillMs) / 1000);
    const refilled = Math.min(
      this.rateLimitCapacity,
      existing.tokens + elapsedSec * this.rateLimitRefillPerSec,
    );

    if (refilled < 1) {
      this.buckets.set(teamId, { tokens: refilled, lastRefillMs: currentMs });
      const deficit = 1 - refilled;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(deficit / this.rateLimitRefillPerSec),
      );
      throw new RateLimitError(
        `Rate limit exceeded for team "${teamId}". Retry in ${retryAfterSeconds}s.`,
        retryAfterSeconds,
      );
    }

    this.buckets.set(teamId, {
      tokens: refilled - 1,
      lastRefillMs: currentMs,
    });
  }

  private pruneFailures(teamId: string): number[] {
    const cutoff = this.now() - this.circuitBreakerWindowMs;
    const recent = (this.failureWindows.get(teamId) ?? []).filter(
      (ts) => ts >= cutoff,
    );
    if (recent.length > 0) {
      this.failureWindows.set(teamId, recent);
    } else {
      this.failureWindows.delete(teamId);
      this.degradedTenants.delete(teamId);
    }
    return recent;
  }

  private assertCircuitClosed(teamId: string): void {
    const recent = this.pruneFailures(teamId);
    if (recent.length >= this.circuitBreakerThreshold) {
      this.degradedTenants.add(teamId);
      throw new CircuitBreakerOpenError(
        `Circuit breaker open for team "${teamId}" after ${recent.length} failures within ${Math.round(this.circuitBreakerWindowMs / 1000)}s.`,
        {
          recentFailures: recent.length,
          threshold: this.circuitBreakerThreshold,
        },
      );
    }
  }

  public recordInfrastructureFailure(teamId: string): TenantHealthStatus {
    const recent = this.pruneFailures(teamId);
    recent.push(this.now());
    this.failureWindows.set(teamId, recent);
    if (recent.length >= this.circuitBreakerThreshold) {
      this.degradedTenants.add(teamId);
    }
    return this.getTenantHealth(teamId);
  }

  public setTenantDegraded(teamId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(teamId);
    } else {
      this.degradedTenants.delete(teamId);
      this.failureWindows.delete(teamId);
    }
  }

  public getTenantHealth(teamId: string): TenantHealthStatus {
    const recent = this.pruneFailures(teamId);
    const bucket = this.buckets.get(teamId);
    const circuitOpen = recent.length >= this.circuitBreakerThreshold;
    return {
      teamId,
      degraded: circuitOpen || this.degradedTenants.has(teamId),
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      recentFailures: recent.length,
      availableTokens: bucket
        ? Math.floor(bucket.tokens)
        : this.rateLimitCapacity,
    };
  }

  public getApprovedCatalog() {
    return APPROVED_MODEL_CATALOG;
  }

  private async runProtected<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.assertTenantNotRateLimited(teamId);
    this.assertCircuitClosed(teamId);
    try {
      return await fn();
    } catch (error) {
      if (
        error instanceof QuarantinedModelLicenseError ||
        error instanceof OptimisticLockError ||
        error instanceof AuditNotFoundError ||
        error instanceof AuditValidationError
      ) {
        throw error;
      }
      this.recordInfrastructureFailure(teamId);
      throw error;
    }
  }

  async listAudits(params: {
    teamId: string;
    status?: string;
    modelId?: string;
    limit?: number;
  }): Promise<{
    audits: AiModelLicenseAuditRecord[];
    health: TenantHealthStatus;
    catalog: typeof APPROVED_MODEL_CATALOG;
  }> {
    const audits = await this.runProtected(params.teamId, () =>
      this.repository.listAudits(params),
    );
    return {
      audits,
      health: this.getTenantHealth(params.teamId),
      catalog: APPROVED_MODEL_CATALOG,
    };
  }

  async getAudit(params: {
    teamId: string;
    auditId: string;
  }): Promise<AiModelLicenseAuditRecord> {
    return this.runProtected(params.teamId, async () => {
      const record = await this.repository.findAuditById(
        params.teamId,
        params.auditId,
      );
      if (!record) {
        throw new AuditNotFoundError(params.auditId);
      }
      return record;
    });
  }

  async createAudit(params: {
    teamId: string;
    actorId: string;
    input: CreateAuditInput;
    idempotencyKey?: string;
  }): Promise<{
    audit: AiModelLicenseAuditRecord;
    usageEvent: AiModelLicenseUsageEventRecord | null;
    unitEconomics: UnitEconomicsResult;
    idempotentReplay: boolean;
  }> {
    return this.runProtected(params.teamId, async () => {
      const secret = this.getSigningSecret();
      const trimmedKey = params.idempotencyKey?.trim() || null;

      if (trimmedKey) {
        const existing = await this.repository.findAuditByIdempotencyKey(
          params.teamId,
          trimmedKey,
        );
        if (existing) {
          const economics = calculateUnitEconomics({
            deploymentTier: existing.deploymentTier as DeploymentTier,
            vramGb: existing.vramGb,
          });
          return {
            audit: existing,
            usageEvent: null,
            unitEconomics: economics,
            idempotentReplay: true,
          };
        }
      }

      const evaluation = evaluateLicensePolicy(
        params.input.modelId,
        params.input.weightLicense,
      );
      if (!evaluation.commercialSafe || evaluation.quarantined) {
        throw new QuarantinedModelLicenseError(evaluation.reason, {
          modelId: params.input.modelId,
          weightLicense: params.input.weightLicense,
          matchedRule: evaluation.matchedRule ?? "UNKNOWN",
        });
      }

      const unitEconomics = calculateUnitEconomics({
        deploymentTier: params.input.deploymentTier,
        vramGb: params.input.vramGb,
        docsPerHour: params.input.docsPerHour,
        pricePer1kDocsUsd: params.input.pricePer1kDocsUsd,
      });

      const status = "APPROVED";
      const auditDigestHex = computeAuditDigestHex(secret, {
        teamId: params.teamId,
        modelId: params.input.modelId.trim(),
        modality: params.input.modality.trim(),
        weightLicense: evaluation.normalizedLicense,
        commercialSafe: true,
        deploymentTier: unitEconomics.deploymentTier,
        vramGb: params.input.vramGb,
        costPer1kDocsUsd: unitEconomics.costPer1kDocsUsd,
        grossMarginPct: unitEconomics.grossMarginPct,
        status,
        version: 1,
      });

      const metadata: JsonObject = {
        ...(params.input.auditMetadataJson ?? {}),
        gpuModel: unitEconomics.gpuModel,
        hourlyRateUsd: unitEconomics.hourlyRateUsd,
        docsPerHour: unitEconomics.docsPerHour,
        pricePer1kDocsUsd: unitEconomics.pricePer1kDocsUsd,
        policyReason: evaluation.reason,
      };

      const audit = await this.repository.createAudit({
        teamId: params.teamId,
        modelId: params.input.modelId.trim(),
        modality: params.input.modality.trim(),
        weightLicense: evaluation.normalizedLicense,
        commercialSafe: true,
        deploymentTier: unitEconomics.deploymentTier,
        vramGb: params.input.vramGb,
        costPer1kDocsUsd: unitEconomics.costPer1kDocsUsd,
        grossMarginPct: unitEconomics.grossMarginPct,
        status,
        auditDigestHex,
        auditMetadataJson: metadata,
        idempotencyKey: trimmedKey,
      });

      const eventIdemKey = trimmedKey
        ? `${trimmedKey}:audit_created`
        : `audit_created:${audit.id}:${generateUuid()}`;
      const eventMetadata: JsonObject = {
        modelId: audit.modelId,
        weightLicense: audit.weightLicense,
        deploymentTier: audit.deploymentTier,
        costPer1kDocsUsd: audit.costPer1kDocsUsd,
        grossMarginPct: audit.grossMarginPct,
      };
      const eventHash = computeUsageEventHash(secret, {
        teamId: params.teamId,
        auditId: audit.id,
        actorId: params.actorId,
        eventType: "AUDIT_CREATED",
        units: 1,
        idempotencyKey: eventIdemKey,
        metadataJson: eventMetadata,
      });

      const usageEvent = await this.repository.appendUsageEvent({
        teamId: params.teamId,
        auditId: audit.id,
        actorId: params.actorId,
        eventType: "AUDIT_CREATED",
        units: 1,
        idempotencyKey: eventIdemKey,
        eventHash,
        metadataJson: eventMetadata,
      });

      return {
        audit,
        usageEvent,
        unitEconomics,
        idempotentReplay: false,
      };
    });
  }

  async updateAudit(params: {
    teamId: string;
    actorId: string;
    input: UpdateAuditInput;
    idempotencyKey?: string;
  }): Promise<{
    audit: AiModelLicenseAuditRecord;
    usageEvent: AiModelLicenseUsageEventRecord;
    unitEconomics: UnitEconomicsResult;
  }> {
    return this.runProtected(params.teamId, async () => {
      const secret = this.getSigningSecret();
      const existing = await this.repository.findAuditById(
        params.teamId,
        params.input.id,
      );
      if (!existing) {
        throw new AuditNotFoundError(params.input.id);
      }
      if (existing.version !== params.input.expectedVersion) {
        throw new OptimisticLockError(
          `Version conflict for audit "${params.input.id}": expected ${params.input.expectedVersion}, actual ${existing.version}.`,
          {
            expectedVersion: params.input.expectedVersion,
            actualVersion: existing.version,
          },
        );
      }

      const nextModelId = (params.input.modelId ?? existing.modelId).trim();
      const nextModality = (params.input.modality ?? existing.modality).trim();
      const nextLicenseRaw = (
        params.input.weightLicense ?? existing.weightLicense
      ).trim();

      const evaluation = evaluateLicensePolicy(nextModelId, nextLicenseRaw);
      if (!evaluation.commercialSafe || evaluation.quarantined) {
        throw new QuarantinedModelLicenseError(evaluation.reason, {
          modelId: nextModelId,
          weightLicense: nextLicenseRaw,
          matchedRule: evaluation.matchedRule ?? "UNKNOWN",
        });
      }

      const nextTier = (params.input.deploymentTier ??
        existing.deploymentTier) as DeploymentTier;
      const nextVramGb = params.input.vramGb ?? existing.vramGb;
      const nextStatus = params.input.status ?? existing.status;

      const unitEconomics = calculateUnitEconomics({
        deploymentTier: nextTier,
        vramGb: nextVramGb,
        docsPerHour: params.input.docsPerHour,
        pricePer1kDocsUsd: params.input.pricePer1kDocsUsd,
      });

      const nextVersion = existing.version + 1;
      const auditDigestHex = computeAuditDigestHex(secret, {
        teamId: params.teamId,
        modelId: nextModelId,
        modality: nextModality,
        weightLicense: evaluation.normalizedLicense,
        commercialSafe: true,
        deploymentTier: unitEconomics.deploymentTier,
        vramGb: nextVramGb,
        costPer1kDocsUsd: unitEconomics.costPer1kDocsUsd,
        grossMarginPct: unitEconomics.grossMarginPct,
        status: nextStatus,
        version: nextVersion,
      });

      const mergedMetadata: JsonObject = {
        ...existing.auditMetadataJson,
        ...(params.input.auditMetadataJson ?? {}),
        gpuModel: unitEconomics.gpuModel,
        hourlyRateUsd: unitEconomics.hourlyRateUsd,
        docsPerHour: unitEconomics.docsPerHour,
        pricePer1kDocsUsd: unitEconomics.pricePer1kDocsUsd,
        policyReason: evaluation.reason,
      };

      const updated = await this.repository.updateAuditWithVersion({
        id: existing.id,
        teamId: params.teamId,
        expectedVersion: params.input.expectedVersion,
        modelId: nextModelId,
        modality: nextModality,
        weightLicense: evaluation.normalizedLicense,
        commercialSafe: true,
        deploymentTier: unitEconomics.deploymentTier,
        vramGb: nextVramGb,
        costPer1kDocsUsd: unitEconomics.costPer1kDocsUsd,
        grossMarginPct: unitEconomics.grossMarginPct,
        status: nextStatus,
        auditDigestHex,
        auditMetadataJson: mergedMetadata,
      });

      if (!updated) {
        throw new OptimisticLockError(
          `Concurrent update detected for audit "${params.input.id}".`,
        );
      }

      const eventIdemKey = params.idempotencyKey?.trim()
        ? `${params.idempotencyKey.trim()}:audit_updated`
        : `audit_updated:${updated.id}:v${updated.version}:${generateUuid()}`;
      const eventMetadata: JsonObject = {
        version: updated.version,
        status: updated.status,
        deploymentTier: updated.deploymentTier,
        costPer1kDocsUsd: updated.costPer1kDocsUsd,
        grossMarginPct: updated.grossMarginPct,
      };
      const eventHash = computeUsageEventHash(secret, {
        teamId: params.teamId,
        auditId: updated.id,
        actorId: params.actorId,
        eventType: "AUDIT_UPDATED",
        units: 1,
        idempotencyKey: eventIdemKey,
        metadataJson: eventMetadata,
      });

      const usageEvent = await this.repository.appendUsageEvent({
        teamId: params.teamId,
        auditId: updated.id,
        actorId: params.actorId,
        eventType: "AUDIT_UPDATED",
        units: 1,
        idempotencyKey: eventIdemKey,
        eventHash,
        metadataJson: eventMetadata,
      });

      return { audit: updated, usageEvent, unitEconomics };
    });
  }

  async deleteAudit(params: {
    teamId: string;
    actorId: string;
    auditId: string;
  }): Promise<{ deleted: true; auditId: string }> {
    return this.runProtected(params.teamId, async () => {
      const deleted = await this.repository.deleteAuditCascade(
        params.teamId,
        params.auditId,
      );
      if (!deleted) {
        throw new AuditNotFoundError(params.auditId);
      }
      return { deleted: true, auditId: params.auditId };
    });
  }

  async listUsageEvents(params: {
    teamId: string;
    auditId?: string;
    limit?: number;
  }): Promise<AiModelLicenseUsageEventRecord[]> {
    return this.runProtected(params.teamId, () =>
      this.repository.listUsageEvents(params),
    );
  }
}
