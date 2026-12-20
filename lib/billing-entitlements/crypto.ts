import {
  EnvConfigError,
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import type {
  BillingEntitlementPayload,
  BillingEntitlementStatus,
} from "./types";

export const BILLING_SIGNING_SECRET_ENV_VARS = [
  "BILLING_ENTITLEMENTS_SIGNING_SECRET",
  "DOCUSEND_AUDIT_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export interface EntitlementAuditChecksumInput {
  teamId: string;
  idempotencyKey: string;
  planTier: string;
  meterKey: string;
  quotaLimit: number;
  usedUnits: number;
  periodStart: string;
  periodEnd: string;
  status: BillingEntitlementStatus;
  version: number;
  payloadJson: BillingEntitlementPayload;
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const entries = sortedKeys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`);
  return `{${entries.join(",")}}`;
}

export function resolveBillingSigningSecret(explicitSecret?: string): string {
  if (explicitSecret !== undefined) {
    const trimmed = explicitSecret.trim();
    if (trimmed.length < 16) {
      throw new EnvConfigError(
        "Provided billing signing secret must be at least 16 characters.",
      );
    }
    return trimmed;
  }
  return resolveSigningSecret(BILLING_SIGNING_SECRET_ENV_VARS);
}

export function buildAuditChecksumPayload(
  input: EntitlementAuditChecksumInput,
): string {
  return canonicalizeJson({
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    planTier: input.planTier,
    meterKey: input.meterKey,
    quotaLimit: input.quotaLimit,
    usedUnits: input.usedUnits,
    periodStart: new Date(input.periodStart).toISOString(),
    periodEnd: new Date(input.periodEnd).toISOString(),
    status: input.status,
    version: input.version,
    payloadJson: input.payloadJson,
  });
}

export function computeEntitlementAuditChecksum(
  input: EntitlementAuditChecksumInput,
  explicitSecret?: string,
): string {
  const secret = resolveBillingSigningSecret(explicitSecret);
  const canonicalPayload = buildAuditChecksumPayload(input);
  return computeHmacSha256Hex(canonicalPayload, secret);
}

export function verifyEntitlementAuditChecksum(
  input: EntitlementAuditChecksumInput,
  expectedHex: string,
  explicitSecret?: string,
): boolean {
  const secret = resolveBillingSigningSecret(explicitSecret);
  const canonicalPayload = buildAuditChecksumPayload(input);
  return verifyHmacSha256Hex(canonicalPayload, expectedHex, secret);
}
