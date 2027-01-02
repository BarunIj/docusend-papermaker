import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const F63_SIGNING_SECRET_ENV_VARS = [
  "DOCUSEND_F63_SIGNING_SECRET",
  "DOCUSEND_AUDIT_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
] as const;

export function getQaSigningSecret(): string {
  return resolveSigningSecret([...F63_SIGNING_SECRET_ENV_VARS]);
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = stableSortValue(record[key]);
    }
    return sorted;
  }
  return value;
}

export interface QaChecksumInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  bidderGroupId: string;
  pageNumber: number;
  anchorJson: Record<string, unknown>;
  questionText: string;
  status: string;
  version: number;
  createdByUserId: string;
  answerText?: string;
}

export function canonicalizeQaPayload(input: QaChecksumInput): string {
  return JSON.stringify(stableSortValue(input));
}

export function signQaThreadChecksum(
  input: QaChecksumInput,
  secret?: string,
): string {
  const signingSecret = secret ?? getQaSigningSecret();
  const payload = canonicalizeQaPayload(input);
  return computeHmacSha256Hex(payload, signingSecret);
}

export function verifyQaThreadChecksum(
  input: QaChecksumInput,
  expectedHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? getQaSigningSecret();
  const payload = canonicalizeQaPayload(input);
  return verifyHmacSha256Hex(payload, expectedHex, signingSecret);
}
