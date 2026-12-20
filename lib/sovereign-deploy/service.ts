import {
  type CloudEventEnvelope,
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { computeAuditChecksum, computeBundleSha256 } from "./crypto";
import {
  PrismaSovereignDeployRepository,
  type SovereignDeployRepository,
} from "./repository";
import {
  BOOT_SLA_MAX_SECONDS,
  type CreateDeploymentReleaseInput,
  type DeploymentReleaseMetaRecord,
  type DeploymentStatus,
  FEATURE_ID,
  type ListDeploymentReleasesOptions,
  type ReconciliationResult,
  SOVEREIGN_DEPLOY_EVENT_SOURCE,
  SOVEREIGN_DEPLOY_EVENT_TYPE,
  SovereignDeployError,
  type UpdateDeploymentReleaseInput,
} from "./types";

export interface SovereignDeployServiceOptions {
  repository?: SovereignDeployRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export function evaluateGitOpsReconciliation(params: {
  requestedStatus: DeploymentStatus;
  bootLatencySec: number;
  airGapped: boolean;
  expectedSha256?: string;
  computedSha256: string;
}): ReconciliationResult {
  const driftDetected =
    params.expectedSha256 !== undefined &&
    params.expectedSha256.toLowerCase() !== params.computedSha256.toLowerCase();
  const slaCompliant = params.bootLatencySec < BOOT_SLA_MAX_SECONDS;

  if (params.requestedStatus === "ROLLED_BACK") {
    return {
      slaCompliant,
      bootLatencySec: params.bootLatencySec,
      slaThresholdSec: BOOT_SLA_MAX_SECONDS,
      effectiveStatus: "ROLLED_BACK",
      driftDetected,
      reason: "Release explicitly rolled back.",
    };
  }

  if (driftDetected) {
    return {
      slaCompliant,
      bootLatencySec: params.bootLatencySec,
      slaThresholdSec: BOOT_SLA_MAX_SECONDS,
      effectiveStatus: "DEGRADED",
      driftDetected: true,
      reason:
        "Bundle SHA-256 drift detected against deterministic manifest digest.",
    };
  }

  if (!slaCompliant) {
    return {
      slaCompliant: false,
      bootLatencySec: params.bootLatencySec,
      slaThresholdSec: BOOT_SLA_MAX_SECONDS,
      effectiveStatus: "DEGRADED",
      driftDetected: false,
      reason: `Boot latency ${params.bootLatencySec}s exceeds <${BOOT_SLA_MAX_SECONDS}s air-gapped SLA.`,
    };
  }

  return {
    slaCompliant: true,
    bootLatencySec: params.bootLatencySec,
    slaThresholdSec: BOOT_SLA_MAX_SECONDS,
    effectiveStatus: params.requestedStatus,
    driftDetected: false,
    reason: params.airGapped
      ? "Air-gapped bundle reconciled within <90s boot SLA."
      : "Bundle reconciled within <90s boot SLA.",
  };
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  return code === "P2002";
}

export class SovereignDeployService {
  private readonly repository: SovereignDeployRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: SovereignDeployServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaSovereignDeployRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private assertResilience(teamId: string): void {
    const rate = this.rateLimiter.consume(teamId, 1);
    if (!rate.allowed) {
      throw new SovereignDeployError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}. Retry after ${rate.retryAfterSec}s.`,
        rate.retryAfterSec,
      );
    }

    if (this.circuitBreaker.isOpen(teamId)) {
      throw new SovereignDeployError(
        503,
        "CIRCUIT_OPEN",
        `Circuit breaker is open for team ${teamId}. Please retry shortly.`,
      );
    }
  }

  private async runWithBreaker<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (err) {
      if (err instanceof SovereignDeployError) {
        if (err.httpStatus >= 500) {
          this.circuitBreaker.recordFailure(teamId);
        }
        throw err;
      }
      this.circuitBreaker.recordFailure(teamId);
      throw err;
    }
  }

  private buildEvent(
    action: "created" | "deduplicated" | "updated" | "deleted",
    teamId: string,
    record: {
      id: string;
      releaseTag: string;
      chartVersion: string;
      airGapped: boolean;
      bootLatencySec: number;
      bundleSha256: string;
      status: DeploymentStatus;
      version: number;
      auditChecksum: string;
    },
    reconciliation?: ReconciliationResult,
  ): CloudEventEnvelope<Record<string, unknown>> {
    return createCloudEvent({
      type: SOVEREIGN_DEPLOY_EVENT_TYPE,
      source: SOVEREIGN_DEPLOY_EVENT_SOURCE,
      subject: `${teamId}/${record.id}`,
      data: {
        featureId: FEATURE_ID,
        action,
        teamId,
        id: record.id,
        releaseTag: record.releaseTag,
        chartVersion: record.chartVersion,
        airGapped: record.airGapped,
        bootLatencySec: record.bootLatencySec,
        bundleSha256: record.bundleSha256,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
        ...(reconciliation ? { reconciliation } : {}),
      },
    });
  }

  async listReleases(
    teamId: string,
    options?: ListDeploymentReleasesOptions,
  ): Promise<DeploymentReleaseMetaRecord[]> {
    this.assertResilience(teamId);
    return this.runWithBreaker(teamId, async () => {
      const rows = await this.repository.listByTeam(teamId, options);
      return rows.filter((row) => row.teamId === teamId);
    });
  }

  async createRelease(
    teamId: string,
    userId: string,
    input: CreateDeploymentReleaseInput,
  ): Promise<{
    record: DeploymentReleaseMetaRecord;
    deduplicated: boolean;
    reconciliation: ReconciliationResult;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.assertResilience(teamId);

    return this.runWithBreaker(teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        teamId,
        input.idempotencyKey,
      );
      if (existing) {
        if (existing.teamId !== teamId) {
          throw new SovereignDeployError(
            403,
            "CROSS_TENANT_ACCESS",
            "Forbidden: release belongs to another team.",
          );
        }
        const reconciliation = evaluateGitOpsReconciliation({
          requestedStatus: existing.status,
          bootLatencySec: existing.bootLatencySec,
          airGapped: existing.airGapped,
          computedSha256: existing.bundleSha256,
        });
        return {
          record: existing,
          deduplicated: true,
          reconciliation,
          event: this.buildEvent(
            "deduplicated",
            teamId,
            existing,
            reconciliation,
          ),
        };
      }

      const airGapped = input.airGapped ?? true;
      const bootLatencySec = input.bootLatencySec ?? 42;
      const payloadJson = input.payloadJson ?? {};
      const computedSha256 = computeBundleSha256({
        releaseTag: input.releaseTag,
        chartVersion: input.chartVersion,
        airGapped,
        payloadJson,
      });
      const bundleSha256 = input.bundleSha256
        ? input.bundleSha256.toLowerCase()
        : computedSha256;

      const reconciliation = evaluateGitOpsReconciliation({
        requestedStatus: input.status ?? "RECONCILED",
        bootLatencySec,
        airGapped,
        expectedSha256: input.bundleSha256,
        computedSha256,
      });

      const version = 1;
      const auditChecksum = computeAuditChecksum(
        {
          teamId,
          idempotencyKey: input.idempotencyKey,
          releaseTag: input.releaseTag,
          chartVersion: input.chartVersion,
          airGapped,
          bootLatencySec,
          bundleSha256,
          status: reconciliation.effectiveStatus,
          version,
        },
        this.signingSecret,
      );

      try {
        const record = await this.repository.create({
          teamId,
          idempotencyKey: input.idempotencyKey,
          releaseTag: input.releaseTag,
          chartVersion: input.chartVersion,
          airGapped,
          bootLatencySec,
          bundleSha256,
          status: reconciliation.effectiveStatus,
          version,
          auditChecksum,
          payloadJson: {
            ...payloadJson,
            reconciliation,
          },
          createdByUserId: userId,
        });

        return {
          record,
          deduplicated: false,
          reconciliation,
          event: this.buildEvent("created", teamId, record, reconciliation),
        };
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          const raceExisting = await this.repository.findByIdempotencyKey(
            teamId,
            input.idempotencyKey,
          );
          if (raceExisting && raceExisting.teamId === teamId) {
            return {
              record: raceExisting,
              deduplicated: true,
              reconciliation,
              event: this.buildEvent(
                "deduplicated",
                teamId,
                raceExisting,
                reconciliation,
              ),
            };
          }
        }
        throw err;
      }
    });
  }

  async updateRelease(
    teamId: string,
    input: UpdateDeploymentReleaseInput,
  ): Promise<{
    record: DeploymentReleaseMetaRecord;
    reconciliation: ReconciliationResult;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.assertResilience(teamId);

    return this.runWithBreaker(teamId, async () => {
      const existing = await this.repository.findById(teamId, input.id);
      if (!existing) {
        throw new SovereignDeployError(
          404,
          "NOT_FOUND",
          `Deployment release ${input.id} not found for team ${teamId}.`,
        );
      }
      if (existing.teamId !== teamId) {
        throw new SovereignDeployError(
          403,
          "CROSS_TENANT_ACCESS",
          "Forbidden: release belongs to another team.",
        );
      }
      if (existing.version !== input.expectedVersion) {
        throw new SovereignDeployError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, actual version ${existing.version}.`,
        );
      }

      const nextAirGapped = input.airGapped ?? existing.airGapped;
      const nextBootLatencySec =
        input.bootLatencySec ?? existing.bootLatencySec;
      const requestedStatus = input.status ?? existing.status;
      const nextPayloadJson =
        input.payloadJson !== undefined
          ? { ...existing.payloadJson, ...input.payloadJson }
          : existing.payloadJson;

      const reconciliation = evaluateGitOpsReconciliation({
        requestedStatus,
        bootLatencySec: nextBootLatencySec,
        airGapped: nextAirGapped,
        computedSha256: existing.bundleSha256,
      });

      const nextVersion = existing.version + 1;
      const auditChecksum = computeAuditChecksum(
        {
          teamId,
          idempotencyKey: existing.idempotencyKey,
          releaseTag: existing.releaseTag,
          chartVersion: existing.chartVersion,
          airGapped: nextAirGapped,
          bootLatencySec: nextBootLatencySec,
          bundleSha256: existing.bundleSha256,
          status: reconciliation.effectiveStatus,
          version: nextVersion,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateWithVersion({
        id: existing.id,
        teamId,
        expectedVersion: input.expectedVersion,
        status: reconciliation.effectiveStatus,
        bootLatencySec: nextBootLatencySec,
        airGapped: nextAirGapped,
        bundleSha256: existing.bundleSha256,
        auditChecksum,
        payloadJson: {
          ...nextPayloadJson,
          reconciliation,
        },
        nextVersion,
      });

      if (!updated) {
        throw new SovereignDeployError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict while updating release ${input.id}.`,
        );
      }

      return {
        record: updated,
        reconciliation,
        event: this.buildEvent("updated", teamId, updated, reconciliation),
      };
    });
  }

  async deleteRelease(
    teamId: string,
    id: string,
  ): Promise<{
    deleted: boolean;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.assertResilience(teamId);

    return this.runWithBreaker(teamId, async () => {
      const existing = await this.repository.findById(teamId, id);
      if (!existing) {
        throw new SovereignDeployError(
          404,
          "NOT_FOUND",
          `Deployment release ${id} not found for team ${teamId}.`,
        );
      }
      if (existing.teamId !== teamId) {
        throw new SovereignDeployError(
          403,
          "CROSS_TENANT_ACCESS",
          "Forbidden: release belongs to another team.",
        );
      }

      const deleted = await this.repository.deleteById(teamId, id);
      if (!deleted) {
        throw new SovereignDeployError(
          404,
          "NOT_FOUND",
          `Deployment release ${id} could not be deleted.`,
        );
      }

      return {
        deleted: true,
        event: this.buildEvent("deleted", teamId, existing),
      };
    });
  }
}
