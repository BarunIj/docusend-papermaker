import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const SIGNING_SECRET_ENV_VARS = [
  "DEAL_VELOCITY_SIGNING_SECRET",
  "DOCUSEND_AUDIT_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  const sorted: Record<string, unknown> = {};
  for (const [key, val] of entries) {
    sorted[key] = canonicalizeValue(val);
  }
  return sorted;
}

export function buildAuditCanonicalPayload(input: {
  teamId: string;
  idempotencyKey: string;
  dealId: string;
  closeProbabilityPct: number;
  estimatedDaysToClose: number;
  bayesianPriorUsed: boolean;
  status: string;
  version: number;
  payloadJson: Record<string, unknown>;
}): string {
  return JSON.stringify(
    canonicalizeValue({
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      dealId: input.dealId,
      closeProbabilityPct: input.closeProbabilityPct,
      estimatedDaysToClose: input.estimatedDaysToClose,
      bayesianPriorUsed: input.bayesianPriorUsed,
      status: input.status,
      version: input.version,
      payloadJson: input.payloadJson,
    }),
  );
}

export function resolveDealVelocitySigningSecret(
  envVarNames: string[] = SIGNING_SECRET_ENV_VARS,
): string {
  return resolveSigningSecret(envVarNames);
}

export function computePredictionAuditChecksum(
  input: Parameters<typeof buildAuditCanonicalPayload>[0],
  secretOverride?: string,
): string {
  const secret = secretOverride ?? resolveDealVelocitySigningSecret();
  const canonical = buildAuditCanonicalPayload(input);
  return computeHmacSha256Hex(canonical, secret);
}

export function verifyPredictionAuditChecksum(
  input: Parameters<typeof buildAuditCanonicalPayload>[0],
  expectedChecksumHex: string,
  secretOverride?: string,
): boolean {
  const secret = secretOverride ?? resolveDealVelocitySigningSecret();
  const canonical = buildAuditCanonicalPayload(input);
  return verifyHmacSha256Hex(canonical, expectedChecksumHex, secret);
}
