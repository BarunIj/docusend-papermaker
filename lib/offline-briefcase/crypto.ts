import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";

const BRIEFCASE_SECRET_ENV_KEYS = [
  "OFFLINE_BRIEFCASE_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export function resolveBriefcaseSecret(explicitSecret?: string): string {
  if (explicitSecret && explicitSecret.trim().length >= 16) {
    return explicitSecret.trim();
  }
  return resolveSigningSecret(BRIEFCASE_SECRET_ENV_KEYS);
}

function deriveAes256Key(
  teamId: string,
  bundleKeySalt: string,
  secret: string,
): Buffer {
  return createHmac("sha256", secret)
    .update(`docusend:r35-f70:aes256gcm:${teamId}:${bundleKeySalt}`)
    .digest();
}

export interface EncryptedBriefcaseEnvelope {
  encryptedPayloadB64: string;
  ivHex: string;
  authTagHex: string;
  cipherAlgorithm: "AES-256-GCM";
}

export function encryptBriefcasePayload(params: {
  teamId: string;
  documentId: string;
  plaintext: string;
  explicitSecret?: string;
}): EncryptedBriefcaseEnvelope {
  const secret = resolveBriefcaseSecret(params.explicitSecret);
  const key = deriveAes256Key(params.teamId, params.documentId, secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${params.teamId}:${params.documentId}`, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(params.plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return {
    encryptedPayloadB64: encrypted.toString("base64"),
    ivHex: iv.toString("hex"),
    authTagHex: authTag.toString("hex"),
    cipherAlgorithm: "AES-256-GCM",
  };
}

export function decryptBriefcasePayload(params: {
  teamId: string;
  documentId: string;
  encryptedPayloadB64: string;
  ivHex: string;
  authTagHex: string;
  explicitSecret?: string;
}): string {
  const secret = resolveBriefcaseSecret(params.explicitSecret);
  const key = deriveAes256Key(params.teamId, params.documentId, secret);
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(params.ivHex, "hex"),
  );
  decipher.setAAD(Buffer.from(`${params.teamId}:${params.documentId}`, "utf8"));
  decipher.setAuthTag(Buffer.from(params.authTagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(params.encryptedPayloadB64, "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function signServerLeaseToken(params: {
  teamId: string;
  bundleId: string;
  recipientUserId: string;
  leaseExpiresAtIso: string;
  version: number;
  explicitSecret?: string;
}): string {
  const secret = resolveBriefcaseSecret(params.explicitSecret);
  const canonical = `${params.teamId}|${params.bundleId}|${params.recipientUserId}|${params.leaseExpiresAtIso}|v${params.version}`;
  return createHmac("sha256", secret).update(canonical).digest("hex");
}

export function verifyServerLeaseToken(params: {
  teamId: string;
  bundleId: string;
  recipientUserId: string;
  leaseExpiresAtIso: string;
  version: number;
  signatureHex: string;
  explicitSecret?: string;
}): boolean {
  const expected = signServerLeaseToken(params);
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(params.signatureHex, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
