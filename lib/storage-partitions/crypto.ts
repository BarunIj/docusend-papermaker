import { createHash, timingSafeEqual } from "node:crypto";

import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import { SHA256_HEX_REGEX } from "./schema";
import type { StoragePartitionStatus, StoragePartitionTier } from "./types";

export const STORAGE_PARTITIONS_SECRET_ENV_VARS = [
  "STORAGE_PARTITIONS_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export interface PartitionAuditDigestFields {
  teamId: string;
  idempotencyKey: string;
  partitionKey: string;
  storageTier: StoragePartitionTier;
  rangeStart: string;
  rangeEnd: string;
  rowCount: number;
  sizeBytes: number;
  backupChecksum: string;
  status: StoragePartitionStatus;
  version: number;
  payloadJson: Record<string, unknown>;
}

/**
 * Resolves the HMAC signing secret strictly from environment variables.
 * Throws EnvConfigError if no valid secret (>= 16 chars) is configured.
 */
export function resolveStoragePartitionsSecret(
  envVarNames: string[] = STORAGE_PARTITIONS_SECRET_ENV_VARS,
): string {
  return resolveSigningSecret(envVarNames);
}

/**
 * Computes a real SHA-256 hex digest using Node's native crypto module.
 */
export function computeSha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export function isValidSha256Hex(value: string): boolean {
  return SHA256_HEX_REGEX.test(value.trim());
}

/**
 * Constant-time SHA-256 verification for partition backup manifests/payloads.
 */
export function verifyBackupChecksumSha256(
  payload: string | Uint8Array,
  expectedChecksumHex: string,
): boolean {
  const normalizedExpected = expectedChecksumHex.trim().toLowerCase();
  if (!isValidSha256Hex(normalizedExpected)) {
    return false;
  }
  const actualHex = computeSha256Hex(payload);
  const a = Buffer.from(actualHex, "utf8");
  const b = Buffer.from(normalizedExpected, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys.map(
    (key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`,
  );
  return `{${entries.join(",")}}`;
}

export function canonicalizeAuditPayload(
  fields: PartitionAuditDigestFields,
): string {
  return stableStringify({
    teamId: fields.teamId,
    idempotencyKey: fields.idempotencyKey,
    partitionKey: fields.partitionKey,
    storageTier: fields.storageTier,
    rangeStart: fields.rangeStart,
    rangeEnd: fields.rangeEnd,
    rowCount: fields.rowCount,
    sizeBytes: fields.sizeBytes,
    backupChecksum: fields.backupChecksum.toLowerCase(),
    status: fields.status,
    version: fields.version,
    payloadJson: fields.payloadJson,
  });
}

export function computePartitionAuditChecksum(
  fields: PartitionAuditDigestFields,
  secret?: string,
): string {
  const resolvedSecret = secret ?? resolveStoragePartitionsSecret();
  const canonical = canonicalizeAuditPayload(fields);
  return computeHmacSha256Hex(canonical, resolvedSecret);
}

export function verifyPartitionAuditChecksum(
  fields: PartitionAuditDigestFields,
  expectedChecksumHex: string,
  secret?: string,
): boolean {
  const resolvedSecret = secret ?? resolveStoragePartitionsSecret();
  const canonical = canonicalizeAuditPayload(fields);
  return verifyHmacSha256Hex(canonical, expectedChecksumHex, resolvedSecret);
}
