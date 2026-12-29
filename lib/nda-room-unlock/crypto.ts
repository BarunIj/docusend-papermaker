import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  createCloudEvent,
  resolveSigningSecret,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";
import type { ComplianceStandard } from "./types";

export const SIGNING_SECRET_ENV_VARS = [
  "NDA_ROOM_UNLOCK_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export function getNdaRoomUnlockSigningSecret(): string {
  return resolveSigningSecret(SIGNING_SECRET_ENV_VARS);
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function hmacSha256Hex(payload: string, secret?: string): string {
  const effectiveSecret = secret ?? getNdaRoomUnlockSigningSecret();
  return createHmac("sha256", effectiveSecret)
    .update(payload, "utf8")
    .digest("hex");
}

export function verifyHmacSignature(
  payload: string,
  expectedHex: string,
  secret?: string,
): boolean {
  const actualHex = hmacSha256Hex(payload, secret);
  const actualBuf = Buffer.from(actualHex, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function generateAclGrantToken(): {
  rawToken: string;
  tokenHash: string;
} {
  const rawToken = `acl_grant_${randomUUID()}_${randomUUID()}`;
  return {
    rawToken,
    tokenHash: sha256Hex(rawToken),
  };
}

export function computeEventHash(params: {
  teamId: string;
  gateId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  metadata: Record<string, unknown>;
}): string {
  const canonical = JSON.stringify({
    teamId: params.teamId,
    gateId: params.gateId,
    actorId: params.actorId,
    eventType: params.eventType,
    units: params.units,
    idempotencyKey: params.idempotencyKey,
    metadata: params.metadata,
  });
  return sha256Hex(canonical);
}

export interface ComplianceCertificate {
  certificateId: string;
  certificatePayload: string;
  certificateSignature: string;
  signatureDigest: string;
}

export function issueComplianceCertificate(params: {
  teamId: string;
  gateId: string;
  dataroomId: string;
  ndaTemplateHash: string;
  signerEmail: string;
  signerFullName: string;
  signedAt: string;
  complianceStandard: ComplianceStandard;
  secret?: string;
}): ComplianceCertificate {
  const secret = params.secret ?? getNdaRoomUnlockSigningSecret();
  const certificateId = `cert_${randomUUID()}`;
  const signatureDigest = sha256Hex(
    `${params.ndaTemplateHash}:${params.signerEmail.toLowerCase()}:${params.signedAt}`,
  );
  const certificatePayload = JSON.stringify({
    certificateId,
    teamId: params.teamId,
    gateId: params.gateId,
    dataroomId: params.dataroomId,
    ndaTemplateHash: params.ndaTemplateHash,
    signerEmail: params.signerEmail.toLowerCase(),
    signerFullName: params.signerFullName,
    signedAt: params.signedAt,
    complianceStandard: params.complianceStandard,
    signatureDigest,
  });
  const certificateSignature = hmacSha256Hex(certificatePayload, secret);
  return {
    certificateId,
    certificatePayload,
    certificateSignature,
    signatureDigest,
  };
}

export function verifyComplianceCertificate(
  certificatePayload: string,
  certificateSignature: string,
  secret?: string,
): boolean {
  return verifyHmacSignature(certificatePayload, certificateSignature, secret);
}

export function buildNdaUnlockCloudEvent(params: {
  type:
    | "com.docusend.nda.gate_created"
    | "com.docusend.nda.signer_executed"
    | "com.docusend.nda.room_unlocked"
    | "com.docusend.nda.redline_flagged"
    | "com.docusend.nda.gate_revoked";
  teamId: string;
  gateId: string;
  dataroomId: string;
  data: Record<string, unknown>;
}): CloudEventEnvelope<Record<string, unknown>> {
  return createCloudEvent({
    type: params.type,
    source: `urn:docusend:nda-room-unlock:${params.teamId}`,
    subject: `dataroom/${params.dataroomId}/gate/${params.gateId}`,
    data: params.data,
  });
}
