import { createHmac, timingSafeEqual } from "node:crypto";

import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";
import type { CiQualityStatus } from "./types";

export const CI_QUALITY_SIGNING_SECRET_ENV_VARS = [
  "DOCUSEND_CI_QUALITY_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export interface SnapshotChecksumInput {
  teamId: string;
  idempotencyKey: string;
  suiteName: string;
  passCount: number;
  failCount: number;
  idorFuzzScore: number;
  p95LatencyMs: number;
  status: CiQualityStatus;
  version: number;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export function resolveCiQualitySigningSecret(): string {
  return resolveSigningSecret([...CI_QUALITY_SIGNING_SECRET_ENV_VARS]);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

export function canonicalizeSnapshotForChecksum(
  input: SnapshotChecksumInput,
): string {
  return stableStringify({
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    suiteName: input.suiteName,
    passCount: input.passCount,
    failCount: input.failCount,
    idorFuzzScore: Number(input.idorFuzzScore.toFixed(2)),
    p95LatencyMs: input.p95LatencyMs,
    status: input.status,
    version: input.version,
    payloadJson: input.payloadJson,
    createdByUserId: input.createdByUserId,
  });
}

export function computeSnapshotAuditChecksum(
  input: SnapshotChecksumInput,
  secretOverride?: string,
): string {
  const secret = secretOverride ?? resolveCiQualitySigningSecret();
  const canonical = canonicalizeSnapshotForChecksum(input);
  return createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

export function verifySnapshotAuditChecksum(
  input: SnapshotChecksumInput,
  expectedChecksum: string,
  secretOverride?: string,
): boolean {
  if (!expectedChecksum || typeof expectedChecksum !== "string") {
    return false;
  }
  const actualChecksum = computeSnapshotAuditChecksum(input, secretOverride);
  const actualBuf = Buffer.from(actualChecksum, "utf8");
  const expectedBuf = Buffer.from(expectedChecksum, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}
