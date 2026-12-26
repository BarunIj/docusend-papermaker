import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";

export const USAGE_METERING_SIGNING_SECRET_ENV_VARS = [
  "USAGE_METERING_SIGNING_SECRET",
  "BILLING_INVOICE_SIGNING_SECRET",
];

export interface UsageLedgerEntryInput {
  teamId: string;
  metric: string;
  delta: number;
  idempotencyKey: string;
  recordedAtIso: string;
}

function resolveSecret(secret?: string): string {
  if (typeof secret === "string" && secret.trim().length > 0) {
    return secret.trim();
  }
  return resolveSigningSecret(USAGE_METERING_SIGNING_SECRET_ENV_VARS);
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = canonicalizeValue(record[key]);
  }
  return sorted;
}

function canonicalJson(payload: Record<string, unknown>): string {
  return JSON.stringify(canonicalizeValue(payload));
}

function timingSafeStringEqual(expected: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(actual, "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

export function computeUsageLedgerHash(
  prevHash: string,
  entry: UsageLedgerEntryInput,
): string {
  const canonical = canonicalJson({
    prevHash: prevHash.trim(),
    teamId: entry.teamId.trim(),
    metric: entry.metric.trim(),
    delta: entry.delta,
    idempotencyKey: entry.idempotencyKey.trim(),
    recordedAtIso: entry.recordedAtIso.trim(),
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function signUsageInvoiceDigest(
  payload: Record<string, unknown>,
  secret?: string,
): string {
  const signingSecret = resolveSecret(secret);
  return createHmac("sha256", signingSecret)
    .update(canonicalJson(payload), "utf8")
    .digest("hex");
}

export function verifyUsageInvoiceDigest(
  payload: Record<string, unknown>,
  signatureHex: string,
  secret?: string,
): boolean {
  if (typeof signatureHex !== "string" || signatureHex.trim().length === 0) {
    return false;
  }
  const expected = signUsageInvoiceDigest(payload, secret);
  return timingSafeStringEqual(expected, signatureHex.trim().toLowerCase());
}
