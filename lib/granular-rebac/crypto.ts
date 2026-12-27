import { createHmac, timingSafeEqual } from "node:crypto";

import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";

import type {
  GranularRebacPayload,
  RebacPolicyStatus,
  RebacRelation,
  RebacResourceType,
} from "./types";

export const GRANULAR_REBAC_SECRET_ENV_VARS = [
  "DOCUSEND_REBAC_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export interface PolicyChecksumInput {
  teamId: string;
  idempotencyKey: string;
  resourceType: RebacResourceType;
  resourceId: string;
  principalId: string;
  relation: RebacRelation;
  permissionMask: number;
  status: RebacPolicyStatus;
  version: number;
  payloadJson: GranularRebacPayload;
  createdByUserId: string;
}

export function getGranularRebacSigningSecret(): string {
  return resolveSigningSecret(GRANULAR_REBAC_SECRET_ENV_VARS);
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
  const entries: string[] = [];
  for (const key of sortedKeys) {
    const entryVal = record[key];
    if (entryVal !== undefined) {
      entries.push(`${JSON.stringify(key)}:${canonicalizeJson(entryVal)}`);
    }
  }
  return `{${entries.join(",")}}`;
}

export function buildPolicyChecksumPayload(input: PolicyChecksumInput): string {
  return canonicalizeJson({
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    principalId: input.principalId,
    relation: input.relation,
    permissionMask: input.permissionMask,
    status: input.status,
    version: input.version,
    payloadJson: input.payloadJson,
    createdByUserId: input.createdByUserId,
  });
}

export function computePolicyAuditChecksum(
  input: PolicyChecksumInput,
  secretOverride?: string,
): string {
  const secret = secretOverride ?? getGranularRebacSigningSecret();
  const canonicalPayload = buildPolicyChecksumPayload(input);
  return createHmac("sha256", secret)
    .update(canonicalPayload, "utf8")
    .digest("hex");
}

export function verifyPolicyAuditChecksum(
  input: PolicyChecksumInput,
  expectedHex: string,
  secretOverride?: string,
): boolean {
  if (!expectedHex || typeof expectedHex !== "string") {
    return false;
  }
  const actualHex = computePolicyAuditChecksum(input, secretOverride);
  const actualBuf = Buffer.from(actualHex, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}
