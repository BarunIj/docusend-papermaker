import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import type { RegionalShardStatus } from "./types";

export const MULTI_REGION_SIGNING_SECRET_ENV_VARS = [
  "MULTI_REGION_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export interface ShardAuditChecksumInput {
  teamId: string;
  idempotencyKey: string;
  homeRegion: string;
  replicaRegions: string[];
  ttfbP95Ms: number;
  status: RegionalShardStatus;
  version: number;
  payloadJson: Record<string, unknown>;
}

export function getMultiRegionSigningSecret(): string {
  return resolveSigningSecret(MULTI_REGION_SIGNING_SECRET_ENV_VARS);
}

function stableNormalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableNormalize);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = stableNormalize(record[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalizeShardAuditPayload(
  input: ShardAuditChecksumInput,
): string {
  const normalized = {
    homeRegion: input.homeRegion,
    idempotencyKey: input.idempotencyKey,
    payloadJson: stableNormalize(input.payloadJson),
    replicaRegions: [...input.replicaRegions].sort(),
    status: input.status,
    teamId: input.teamId,
    ttfbP95Ms: input.ttfbP95Ms,
    version: input.version,
  };
  return JSON.stringify(normalized);
}

export function signShardAuditChecksum(
  input: ShardAuditChecksumInput,
  secret?: string,
): string {
  const resolvedSecret = secret ?? getMultiRegionSigningSecret();
  const payload = canonicalizeShardAuditPayload(input);
  return computeHmacSha256Hex(payload, resolvedSecret);
}

export function verifyShardAuditChecksum(
  input: ShardAuditChecksumInput,
  expectedChecksumHex: string,
  secret?: string,
): boolean {
  const resolvedSecret = secret ?? getMultiRegionSigningSecret();
  const payload = canonicalizeShardAuditPayload(input);
  return verifyHmacSha256Hex(payload, expectedChecksumHex, resolvedSecret);
}
