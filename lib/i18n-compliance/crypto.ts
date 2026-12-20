import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import type { TextDirection } from "./types.ts";

export const I18N_COMPLIANCE_SECRET_ENV_VARS = [
  "I18N_COMPLIANCE_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export function getI18nComplianceSigningSecret(): string {
  return resolveSigningSecret([...I18N_COMPLIANCE_SECRET_ENV_VARS]);
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export interface BundleChecksumInput {
  teamId: string;
  idempotencyKey: string;
  locale: string;
  direction: TextDirection;
  regionCode: string;
  gzipSizeBytes: number;
  status: string;
  version: number;
  payloadJson: Record<string, unknown>;
}

export function buildCanonicalChecksumPayload(
  input: BundleChecksumInput,
): string {
  return JSON.stringify(
    canonicalizeValue({
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      locale: input.locale,
      direction: input.direction,
      regionCode: input.regionCode,
      gzipSizeBytes: input.gzipSizeBytes,
      status: input.status,
      version: input.version,
      payloadJson: input.payloadJson,
    }),
  );
}

export function computeBundleAuditChecksum(
  input: BundleChecksumInput,
  secret?: string,
): string {
  const signingSecret = secret ?? getI18nComplianceSigningSecret();
  const canonicalPayload = buildCanonicalChecksumPayload(input);
  return computeHmacSha256Hex(canonicalPayload, signingSecret);
}

export function verifyBundleAuditChecksum(
  input: BundleChecksumInput,
  expectedChecksumHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? getI18nComplianceSigningSecret();
  const canonicalPayload = buildCanonicalChecksumPayload(input);
  return verifyHmacSha256Hex(
    canonicalPayload,
    expectedChecksumHex,
    signingSecret,
  );
}
