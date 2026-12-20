import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const SIGNING_SECRET_ENV_VARS = [
  "MA_READINESS_SCORER_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export function resolveMaReadinessSigningSecret(): string {
  return resolveSigningSecret([...SIGNING_SECRET_ENV_VARS]);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const entries = sortedKeys.map(
    (key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`,
  );
  return `{${entries.join(",")}}`;
}

export interface AuditChecksumInput {
  teamId: string;
  idempotencyKey: string;
  sectorTaxonomy: string;
  coveragePct: number;
  missingDocs: string[];
  status: string;
  version: number;
  payloadJson: Record<string, unknown>;
}

export function buildCanonicalChecksumPayload(
  input: AuditChecksumInput,
): string {
  return stableStringify({
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    sectorTaxonomy: input.sectorTaxonomy,
    coveragePct: input.coveragePct,
    missingDocs: [...input.missingDocs].sort(),
    status: input.status,
    version: input.version,
    payloadJson: input.payloadJson,
  });
}

export function computeAuditChecksum(
  input: AuditChecksumInput,
  secret?: string,
): string {
  const signingSecret = secret ?? resolveMaReadinessSigningSecret();
  const canonical = buildCanonicalChecksumPayload(input);
  return computeHmacSha256Hex(canonical, signingSecret);
}

export function verifyAuditChecksum(
  input: AuditChecksumInput,
  expectedHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? resolveMaReadinessSigningSecret();
  const canonical = buildCanonicalChecksumPayload(input);
  return verifyHmacSha256Hex(canonical, expectedHex, signingSecret);
}
