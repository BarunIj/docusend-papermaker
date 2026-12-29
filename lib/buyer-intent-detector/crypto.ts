import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const BUYER_INTENT_SECRET_ENV_VARS = [
  "BUYER_INTENT_AUDIT_SECRET",
  "DOCUSEND_AUDIT_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`)
    .join(",")}}`;
}

export function resolveBuyerIntentSigningSecret(): string {
  return resolveSigningSecret(BUYER_INTENT_SECRET_ENV_VARS);
}

export function computeBuyerIntentAuditChecksum(
  payload: Record<string, unknown>,
  secret?: string,
): string {
  const activeSecret = secret ?? resolveBuyerIntentSigningSecret();
  return computeHmacSha256Hex(canonicalize(payload), activeSecret);
}

export function verifyBuyerIntentAuditChecksum(
  payload: Record<string, unknown>,
  expectedChecksum: string,
  secret?: string,
): boolean {
  const activeSecret = secret ?? resolveBuyerIntentSigningSecret();
  return verifyHmacSha256Hex(
    canonicalize(payload),
    expectedChecksum,
    activeSecret,
  );
}
