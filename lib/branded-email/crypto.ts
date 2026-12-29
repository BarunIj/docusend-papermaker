import {
  EnvConfigError,
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import {
  R35_F26_FEATURE_ID,
  type BrandedEmailDirection,
  type BrandedEmailStatus,
} from "./types";

export const BRANDED_EMAIL_SIGNING_ENV_VARS = [
  "BRANDED_EMAIL_DKIM_SIGNING_SECRET",
  "DOCUSEND_BRANDED_EMAIL_SECRET",
  "DOCUSEND_V2_SIGNING_SECRET",
];

const DKIM_SIGNATURE_PREFIX = "dkim-hmac-sha256:v1:";
const AUDIT_CHECKSUM_PREFIX = "hmac-sha256:v1:";

export function resolveBrandedEmailSigningSecret(
  overrideSecret?: string,
): string {
  if (overrideSecret !== undefined) {
    const trimmed = overrideSecret.trim();
    if (trimmed.length < 16) {
      throw new EnvConfigError(
        "Branded email signing secret must be at least 16 characters.",
      );
    }
    return trimmed;
  }
  return resolveSigningSecret(BRANDED_EMAIL_SIGNING_ENV_VARS);
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const normalized: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    if (record[key] !== undefined) {
      normalized[key] = canonicalizeValue(record[key]);
    }
  }
  return normalized;
}

export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export interface DkimRelayDigestInput {
  teamId: string;
  idempotencyKey: string;
  senderDomain: string;
  recipientEmail: string;
  direction: BrandedEmailDirection;
  payloadJson: Record<string, unknown>;
}

function buildDkimRelayCanonicalPayload(input: DkimRelayDigestInput): string {
  return canonicalizeJson({
    featureId: R35_F26_FEATURE_ID,
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    senderDomain: input.senderDomain.toLowerCase(),
    recipientEmail: input.recipientEmail.toLowerCase(),
    direction: input.direction,
    payloadJson: input.payloadJson,
  });
}

export function computeDkimRelaySignature(
  input: DkimRelayDigestInput,
  signingSecret?: string,
): string {
  const secret = resolveBrandedEmailSigningSecret(signingSecret);
  const canonicalPayload = buildDkimRelayCanonicalPayload(input);
  const digestHex = computeHmacSha256Hex(canonicalPayload, secret);
  return `${DKIM_SIGNATURE_PREFIX}${digestHex}`;
}

export function verifyDkimRelaySignature(
  input: DkimRelayDigestInput,
  signature: string,
  signingSecret?: string,
): boolean {
  if (!signature.startsWith(DKIM_SIGNATURE_PREFIX)) {
    return false;
  }
  const secret = resolveBrandedEmailSigningSecret(signingSecret);
  const expectedHex = signature.slice(DKIM_SIGNATURE_PREFIX.length);
  if (!expectedHex) {
    return false;
  }
  const canonicalPayload = buildDkimRelayCanonicalPayload(input);
  return verifyHmacSha256Hex(canonicalPayload, expectedHex, secret);
}

export interface AuditChecksumInput {
  teamId: string;
  idempotencyKey: string;
  senderDomain: string;
  recipientEmail: string;
  direction: BrandedEmailDirection;
  dkimSignature: string;
  enqueueMs: number;
  status: BrandedEmailStatus;
  version: number;
  payloadJson: Record<string, unknown>;
}

function buildAuditCanonicalPayload(input: AuditChecksumInput): string {
  return canonicalizeJson({
    featureId: R35_F26_FEATURE_ID,
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    senderDomain: input.senderDomain.toLowerCase(),
    recipientEmail: input.recipientEmail.toLowerCase(),
    direction: input.direction,
    dkimSignature: input.dkimSignature,
    enqueueMs: input.enqueueMs,
    status: input.status,
    version: input.version,
    payloadJson: input.payloadJson,
  });
}

export function computeAuditChecksum(
  input: AuditChecksumInput,
  signingSecret?: string,
): string {
  const secret = resolveBrandedEmailSigningSecret(signingSecret);
  const canonicalPayload = buildAuditCanonicalPayload(input);
  const digestHex = computeHmacSha256Hex(canonicalPayload, secret);
  return `${AUDIT_CHECKSUM_PREFIX}${digestHex}`;
}

export function verifyAuditChecksum(
  input: AuditChecksumInput,
  checksum: string,
  signingSecret?: string,
): boolean {
  if (!checksum.startsWith(AUDIT_CHECKSUM_PREFIX)) {
    return false;
  }
  const secret = resolveBrandedEmailSigningSecret(signingSecret);
  const expectedHex = checksum.slice(AUDIT_CHECKSUM_PREFIX.length);
  if (!expectedHex) {
    return false;
  }
  const canonicalPayload = buildAuditCanonicalPayload(input);
  return verifyHmacSha256Hex(canonicalPayload, expectedHex, secret);
}
