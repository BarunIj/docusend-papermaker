import { createHash } from "node:crypto";
import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import type { DeploymentStatus } from "./types";

export const SOVEREIGN_DEPLOY_SECRET_ENV_VARS = [
  "SOVEREIGN_DEPLOY_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "SIGNET_SIGNING_SECRET",
];

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = canonicalizeValue(record[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function computeBundleSha256(params: {
  releaseTag: string;
  chartVersion: string;
  airGapped: boolean;
  payloadJson?: Record<string, unknown>;
}): string {
  const canonical = canonicalJsonStringify({
    releaseTag: params.releaseTag,
    chartVersion: params.chartVersion,
    airGapped: params.airGapped,
    payloadJson: params.payloadJson ?? {},
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function getSovereignDeploySigningSecret(
  envVarNames?: string[],
): string {
  return resolveSigningSecret(envVarNames ?? SOVEREIGN_DEPLOY_SECRET_ENV_VARS);
}

export function buildAuditChecksumPayload(params: {
  teamId: string;
  idempotencyKey: string;
  releaseTag: string;
  chartVersion: string;
  airGapped: boolean;
  bootLatencySec: number;
  bundleSha256: string;
  status: DeploymentStatus;
  version: number;
}): string {
  return canonicalJsonStringify(params);
}

export function computeAuditChecksum(
  params: {
    teamId: string;
    idempotencyKey: string;
    releaseTag: string;
    chartVersion: string;
    airGapped: boolean;
    bootLatencySec: number;
    bundleSha256: string;
    status: DeploymentStatus;
    version: number;
  },
  secret?: string,
): string {
  const resolvedSecret = secret ?? getSovereignDeploySigningSecret();
  const payload = buildAuditChecksumPayload(params);
  return computeHmacSha256Hex(payload, resolvedSecret);
}

export function verifyAuditChecksum(
  params: {
    teamId: string;
    idempotencyKey: string;
    releaseTag: string;
    chartVersion: string;
    airGapped: boolean;
    bootLatencySec: number;
    bundleSha256: string;
    status: DeploymentStatus;
    version: number;
  },
  expectedHex: string,
  secret?: string,
): boolean {
  const resolvedSecret = secret ?? getSovereignDeploySigningSecret();
  const payload = buildAuditChecksumPayload(params);
  return verifyHmacSha256Hex(payload, expectedHex, resolvedSecret);
}
