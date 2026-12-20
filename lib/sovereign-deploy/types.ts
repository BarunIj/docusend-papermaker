export const FEATURE_ID = "R35-F31" as const;

export const SOVEREIGN_DEPLOY_EVENT_TYPE =
  "com.signet.r35.air_gapped_sovereign_docker_helm_bundle.v1" as const;

export const SOVEREIGN_DEPLOY_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/sovereign-deploy" as const;

export const BOOT_SLA_MAX_SECONDS = 90 as const;

export const DEPLOYMENT_STATUSES = [
  "RECONCILED",
  "DEPLOYING",
  "ROLLED_BACK",
  "DEGRADED",
] as const;

export type DeploymentStatus = (typeof DEPLOYMENT_STATUSES)[number];

export interface SovereignBundleManifest {
  releaseTag: string;
  chartVersion: string;
  airGapped: boolean;
  images?: string[];
  helmValuesHash?: string;
  registryMirror?: string;
}

export interface DeploymentReleaseMetaRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  releaseTag: string;
  chartVersion: string;
  airGapped: boolean;
  bootLatencySec: number;
  bundleSha256: string;
  status: DeploymentStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateDeploymentReleaseInput {
  idempotencyKey: string;
  releaseTag: string;
  chartVersion: string;
  airGapped?: boolean;
  bootLatencySec?: number;
  bundleSha256?: string;
  status?: DeploymentStatus;
  payloadJson?: Record<string, unknown>;
}

export interface UpdateDeploymentReleaseInput {
  id: string;
  expectedVersion: number;
  status?: DeploymentStatus;
  bootLatencySec?: number;
  airGapped?: boolean;
  payloadJson?: Record<string, unknown>;
}

export interface ListDeploymentReleasesOptions {
  releaseTag?: string;
  status?: DeploymentStatus;
  limit?: number;
}

export interface ReconciliationResult {
  slaCompliant: boolean;
  bootLatencySec: number;
  slaThresholdSec: number;
  effectiveStatus: DeploymentStatus;
  driftDetected: boolean;
  reason: string;
}

export class SovereignDeployError extends Error {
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
    this.name = "SovereignDeployError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
