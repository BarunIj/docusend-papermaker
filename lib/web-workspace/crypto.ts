import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const WEB_WORKSPACE_SIGNING_SECRET_ENV_VARS = [
  "DOCUSEND_WEB_WORKSPACE_SIGNING_SECRET",
  "DOCUSEND_AUDIT_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([a], [b]) => a.localeCompare(b),
    );
    const sorted: Record<string, unknown> = {};
    for (const [key, val] of entries) {
      sorted[key] = canonicalizeValue(val);
    }
    return sorted;
  }
  return value;
}

export interface AuditChecksumInput {
  teamId: string;
  idempotencyKey: string;
  userId: string;
  status: string;
  version: number;
  onboardingDone: boolean;
  lcpMs: number;
  prefsJson: Record<string, unknown>;
  payloadJson: Record<string, unknown>;
}

export function buildCanonicalAuditPayload(input: AuditChecksumInput): string {
  return JSON.stringify(
    canonicalizeValue({
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      userId: input.userId,
      status: input.status,
      version: input.version,
      onboardingDone: input.onboardingDone,
      lcpMs: input.lcpMs,
      prefsJson: input.prefsJson,
      payloadJson: input.payloadJson,
    }),
  );
}

export function resolveWebWorkspaceSigningSecret(
  envVarNames: string[] = WEB_WORKSPACE_SIGNING_SECRET_ENV_VARS,
): string {
  return resolveSigningSecret(envVarNames);
}

export function computeWebWorkspaceAuditChecksum(
  input: AuditChecksumInput,
  secret?: string,
): string {
  const signingSecret = secret ?? resolveWebWorkspaceSigningSecret();
  const payload = buildCanonicalAuditPayload(input);
  return computeHmacSha256Hex(payload, signingSecret);
}

export function verifyWebWorkspaceAuditChecksum(
  input: AuditChecksumInput,
  expectedHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? resolveWebWorkspaceSigningSecret();
  const payload = buildCanonicalAuditPayload(input);
  return verifyHmacSha256Hex(payload, expectedHex, signingSecret);
}
