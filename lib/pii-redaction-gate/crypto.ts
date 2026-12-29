import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import type { PiiRedactionGateAuditEnvelope } from "./types";

export const PII_REDACTION_GATE_SECRET_ENV_VARS = [
  "DOCUSEND_PII_GATE_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export function resolveGateSigningSecret(envVarNames?: string[]): string {
  return resolveSigningSecret(
    envVarNames ?? PII_REDACTION_GATE_SECRET_ENV_VARS,
  );
}

export function canonicalizeAuditEnvelope(
  envelope: PiiRedactionGateAuditEnvelope,
): string {
  return JSON.stringify({
    featureId: envelope.featureId,
    teamId: envelope.teamId,
    documentId: envelope.documentId,
    idempotencyKey: envelope.idempotencyKey,
    findingsCount: envelope.findingsCount,
    status: envelope.status,
    version: envelope.version,
    createdByUserId: envelope.createdByUserId,
  });
}

export function computeAuditChecksum(
  envelope: PiiRedactionGateAuditEnvelope,
  secret?: string,
): string {
  const signingSecret = secret ?? resolveGateSigningSecret();
  const payload = canonicalizeAuditEnvelope(envelope);
  return computeHmacSha256Hex(payload, signingSecret);
}

export function verifyAuditChecksum(
  envelope: PiiRedactionGateAuditEnvelope,
  expectedHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? resolveGateSigningSecret();
  const payload = canonicalizeAuditEnvelope(envelope);
  return verifyHmacSha256Hex(payload, expectedHex, signingSecret);
}
