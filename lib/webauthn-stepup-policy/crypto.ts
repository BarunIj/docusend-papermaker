import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const WEBAUTHN_STEPUP_SIGNING_SECRET_ENV_VARS = [
  "DOCUSEND_WEBAUTHN_STEPUP_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export interface AuditChecksumPayload {
  teamId: string;
  idempotencyKey: string;
  folderId: string;
  requireFido2: boolean;
  ssoDomain: string;
  verifyLatencyMs: number;
  status: string;
  version: number;
  createdByUserId: string;
}

export function getWebauthnStepupSigningSecret(): string {
  return resolveSigningSecret([...WEBAUTHN_STEPUP_SIGNING_SECRET_ENV_VARS]);
}

export function canonicalizeAuditPayload(
  payload: AuditChecksumPayload,
): string {
  return JSON.stringify({
    teamId: payload.teamId,
    idempotencyKey: payload.idempotencyKey,
    folderId: payload.folderId,
    requireFido2: payload.requireFido2,
    ssoDomain: payload.ssoDomain.trim().toLowerCase(),
    verifyLatencyMs: payload.verifyLatencyMs,
    status: payload.status,
    version: payload.version,
    createdByUserId: payload.createdByUserId,
  });
}

export function computePolicyAuditChecksum(
  payload: AuditChecksumPayload,
  secret?: string,
): string {
  const signingSecret = secret ?? getWebauthnStepupSigningSecret();
  return computeHmacSha256Hex(canonicalizeAuditPayload(payload), signingSecret);
}

export function verifyPolicyAuditChecksum(
  payload: AuditChecksumPayload,
  expectedChecksumHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? getWebauthnStepupSigningSecret();
  return verifyHmacSha256Hex(
    canonicalizeAuditPayload(payload),
    expectedChecksumHex,
    signingSecret,
  );
}
