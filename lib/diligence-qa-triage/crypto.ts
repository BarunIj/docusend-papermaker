import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const SIGNING_SECRET_ENV_VARS = [
  "DILIGENCE_QA_TRIAGE_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  return `{${sortedKeys
    .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`)
    .join(",")}}`;
}

export function getTriageSigningSecret(): string {
  return resolveSigningSecret(SIGNING_SECRET_ENV_VARS);
}

export function computeAuditChecksum(
  payload: Record<string, unknown>,
  secret?: string,
): string {
  const signingSecret = secret ?? getTriageSigningSecret();
  return computeHmacSha256Hex(canonicalize(payload), signingSecret);
}

export function verifyAuditChecksum(
  payload: Record<string, unknown>,
  expectedChecksum: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? getTriageSigningSecret();
  return verifyHmacSha256Hex(
    canonicalize(payload),
    expectedChecksum,
    signingSecret,
  );
}
