import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const VDR_OVERLAY_SIGNING_SECRET_ENV_VARS = [
  "VDR_TRANSLATION_OVERLAY_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "SIGNING_SECRET",
] as const;

export function resolveVdrOverlaySigningSecret(): string {
  return resolveSigningSecret([...VDR_OVERLAY_SIGNING_SECRET_ENV_VARS]);
}

export function canonicalizeForSigning(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeForSigning(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const entries = sortedKeys.map(
    (key) => `${JSON.stringify(key)}:${canonicalizeForSigning(record[key])}`,
  );
  return `{${entries.join(",")}}`;
}

export function computeOverlayAuditChecksum(
  payload: Record<string, unknown>,
  secret?: string,
): string {
  const signingSecret = secret ?? resolveVdrOverlaySigningSecret();
  const canonical = canonicalizeForSigning(payload);
  return computeHmacSha256Hex(canonical, signingSecret);
}

export function verifyOverlayAuditChecksum(
  payload: Record<string, unknown>,
  expectedChecksumHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? resolveVdrOverlaySigningSecret();
  const canonical = canonicalizeForSigning(payload);
  return verifyHmacSha256Hex(canonical, expectedChecksumHex, signingSecret);
}

export function computeTextIntegrityMac(text: string, secret?: string): string {
  const signingSecret = secret ?? resolveVdrOverlaySigningSecret();
  return computeHmacSha256Hex(text, signingSecret);
}
