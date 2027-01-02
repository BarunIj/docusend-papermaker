import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import {
  type MetricDriftPayload,
  type MetricDriftStatus,
  SIGNING_SECRET_ENV_VARS,
} from "./types";

export interface AuditChecksumInput {
  teamId: string;
  idempotencyKey: string;
  metricName: string;
  sourceDocId: string;
  comparisonDocId: string;
  variancePct: number;
  status: MetricDriftStatus;
  version: number;
  payloadJson: MetricDriftPayload;
  createdByUserId: string;
}

function stableSortValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stableSortValue(item));
  }
  const sorted: Record<string, unknown> = {};
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  for (const [k, v] of entries) {
    if (v !== undefined) {
      sorted[k] = stableSortValue(v);
    }
  }
  return sorted;
}

export function canonicalizeAuditPayload(input: AuditChecksumInput): string {
  return JSON.stringify(stableSortValue(input));
}

export function resolveMetricDriftSigningSecret(): string {
  return resolveSigningSecret([...SIGNING_SECRET_ENV_VARS]);
}

export function computeAuditChecksum(
  input: AuditChecksumInput,
  secret?: string,
): string {
  const signingSecret = secret ?? resolveMetricDriftSigningSecret();
  return computeHmacSha256Hex(canonicalizeAuditPayload(input), signingSecret);
}

export function verifyAuditChecksum(
  input: AuditChecksumInput,
  expectedHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? resolveMetricDriftSigningSecret();
  return verifyHmacSha256Hex(
    canonicalizeAuditPayload(input),
    expectedHex,
    signingSecret,
  );
}
