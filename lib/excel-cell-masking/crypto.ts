import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const EXCEL_CELL_MASKING_SIGNING_ENV_VARS = [
  "EXCEL_CELL_MASKING_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = canonicalize(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function serializeCanonicalPayload(payload: unknown): string {
  return JSON.stringify(canonicalize(payload));
}

export function getExcelCellMaskingSigningSecret(): string {
  return resolveSigningSecret(EXCEL_CELL_MASKING_SIGNING_ENV_VARS);
}

export function computeAuditChecksum(
  payload: unknown,
  secret?: string,
): string {
  const signingSecret = secret ?? getExcelCellMaskingSigningSecret();
  return computeHmacSha256Hex(
    serializeCanonicalPayload(payload),
    signingSecret,
  );
}

export function verifyAuditChecksum(
  payload: unknown,
  expectedChecksum: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? getExcelCellMaskingSigningSecret();
  return verifyHmacSha256Hex(
    serializeCanonicalPayload(payload),
    expectedChecksum,
    signingSecret,
  );
}
