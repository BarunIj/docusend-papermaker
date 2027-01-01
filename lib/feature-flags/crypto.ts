import { createHash } from "node:crypto";

import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import type { ExperimentAssignmentStatus } from "./types";

export const FEATURE_FLAGS_SECRET_ENV_VARS = [
  "FEATURE_FLAGS_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

/**
 * Computes a deterministic sticky bucket score in the range 0..99 using
 * cryptographic SHA-256 over the tenant-scoped flag and subject tuple.
 */
export function computeStickyBucketScore(
  teamId: string,
  flagKey: string,
  subjectKey: string,
): number {
  const canonicalInput = `${teamId}:${flagKey}:${subjectKey}`;
  const digest = createHash("sha256").update(canonicalInput, "utf8").digest();
  return digest.readUInt32BE(0) % 100;
}

/**
 * Resolves the assigned variant from a deterministic bucket score (0..99)
 * and rollout percentage (0..100).
 */
export function resolveDeterministicVariant(
  bucketScore: number,
  rolloutPct: number,
  treatmentVariant = "treatment",
  controlVariant = "control",
): string {
  const clampedRollout = Math.max(0, Math.min(100, Math.trunc(rolloutPct)));
  if (clampedRollout === 0) {
    return controlVariant;
  }
  if (clampedRollout === 100) {
    return treatmentVariant;
  }
  return bucketScore < clampedRollout ? treatmentVariant : controlVariant;
}

export interface AuditChecksumInput {
  teamId: string;
  idempotencyKey: string;
  flagKey: string;
  subjectKey: string;
  variant: string;
  rolloutPct: number;
  bucketScore: number;
  status: ExperimentAssignmentStatus;
  version: number;
}

function serializeAuditPayload(input: AuditChecksumInput): string {
  return JSON.stringify([
    input.teamId,
    input.idempotencyKey,
    input.flagKey,
    input.subjectKey,
    input.variant,
    input.rolloutPct,
    input.bucketScore,
    input.status,
    input.version,
  ]);
}

export function resolveFeatureFlagsSigningSecret(
  envVarNames: string[] = FEATURE_FLAGS_SECRET_ENV_VARS,
): string {
  return resolveSigningSecret(envVarNames);
}

export function computeAssignmentAuditChecksum(
  input: AuditChecksumInput,
  secret?: string,
): string {
  const signingSecret = secret ?? resolveFeatureFlagsSigningSecret();
  return computeHmacSha256Hex(serializeAuditPayload(input), signingSecret);
}

export function verifyAssignmentAuditChecksum(
  input: AuditChecksumInput,
  expectedHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? resolveFeatureFlagsSigningSecret();
  return verifyHmacSha256Hex(
    serializeAuditPayload(input),
    expectedHex,
    signingSecret,
  );
}
