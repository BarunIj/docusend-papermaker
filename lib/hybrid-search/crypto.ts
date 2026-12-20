import { createHmac, timingSafeEqual } from "node:crypto";

import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";

export const HYBRID_SEARCH_SIGNING_ENV_VARS = [
  "DOCUSEND_SEARCH_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    const normalized: Record<string, unknown> = {};
    for (const [key, val] of entries) {
      normalized[key] = canonicalizeValue(val);
    }
    return normalized;
  }
  return value;
}

export function canonicalizeCheckpointPayload(payload: unknown): string {
  return JSON.stringify(canonicalizeValue(payload));
}

export interface CheckpointChecksumInput {
  teamId: string;
  idempotencyKey: string;
  indexName: string;
  cursorToken: string;
  indexedDocCount: number;
  status: string;
  version: number;
  payloadJson: unknown;
}

export function resolveHybridSearchSigningSecret(): string {
  return resolveSigningSecret(HYBRID_SEARCH_SIGNING_ENV_VARS);
}

export function computeCheckpointAuditChecksum(
  input: CheckpointChecksumInput,
): string {
  const secret = resolveHybridSearchSigningSecret();
  const canonical = canonicalizeCheckpointPayload(input);
  return createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

export function verifyCheckpointAuditChecksum(
  input: CheckpointChecksumInput,
  expectedChecksum: string,
): boolean {
  if (!expectedChecksum || !/^[0-9a-f]{64}$/i.test(expectedChecksum)) {
    return false;
  }
  const actualChecksum = computeCheckpointAuditChecksum(input);
  const actualBuf = Buffer.from(actualChecksum, "utf8");
  const expectedBuf = Buffer.from(expectedChecksum.toLowerCase(), "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}
