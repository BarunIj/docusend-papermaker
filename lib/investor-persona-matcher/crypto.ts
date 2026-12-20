import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const INVESTOR_PERSONA_SIGNING_SECRET_ENV_VARS = [
  "INVESTOR_PERSONA_MATCHER_SIGNING_SECRET",
  "DOCUSEND_PAPERMAKER_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export interface AuditChecksumInput {
  teamId: string;
  idempotencyKey: string;
  inviteDomain: string;
  inferredPersona: string;
  thesisScore: number;
  gdprOptOut: boolean;
  status: string;
  version: number;
  payloadJson: unknown;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`)
    .join(",")}}`;
}

export function buildCanonicalAuditPayload(input: AuditChecksumInput): string {
  return stableStringify({
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    inviteDomain: input.inviteDomain.toLowerCase(),
    inferredPersona: input.inferredPersona,
    thesisScore: Number(input.thesisScore.toFixed(6)),
    gdprOptOut: Boolean(input.gdprOptOut),
    status: input.status,
    version: input.version,
    payloadJson: input.payloadJson,
  });
}

export function getInvestorPersonaSigningSecret(): string {
  return resolveSigningSecret([...INVESTOR_PERSONA_SIGNING_SECRET_ENV_VARS]);
}

export function computeAuditChecksum(
  input: AuditChecksumInput,
  secret?: string,
): string {
  const signingSecret = secret ?? getInvestorPersonaSigningSecret();
  const canonical = buildCanonicalAuditPayload(input);
  return computeHmacSha256Hex(canonical, signingSecret);
}

export function verifyAuditChecksum(
  input: AuditChecksumInput,
  expectedChecksumHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? getInvestorPersonaSigningSecret();
  const canonical = buildCanonicalAuditPayload(input);
  return verifyHmacSha256Hex(canonical, expectedChecksumHex, signingSecret);
}
