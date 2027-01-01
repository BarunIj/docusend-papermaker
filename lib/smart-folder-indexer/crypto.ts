import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const SMART_FOLDER_INDEXER_SECRET_ENV_VARS = [
  "SMART_FOLDER_INDEXER_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = canonicalize(record[key]);
    }
    return sorted;
  }
  return value;
}

export function stableSerialize(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function getIndexerSigningSecret(override?: string): string {
  if (override !== undefined) {
    const trimmed = override.trim();
    if (trimmed.length >= 16) {
      return trimmed;
    }
  }
  return resolveSigningSecret(SMART_FOLDER_INDEXER_SECRET_ENV_VARS);
}

export function computeAuditChecksum(
  payload: Record<string, unknown>,
  secretOverride?: string,
): string {
  const secret = getIndexerSigningSecret(secretOverride);
  return computeHmacSha256Hex(stableSerialize(payload), secret);
}

export function verifyAuditChecksum(
  payload: Record<string, unknown>,
  expectedHex: string,
  secretOverride?: string,
): boolean {
  const secret = getIndexerSigningSecret(secretOverride);
  return verifyHmacSha256Hex(stableSerialize(payload), expectedHex, secret);
}
