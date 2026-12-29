import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import type { SealedEnvelope } from "./types";

export { computeHmacSha256Hex, resolveSigningSecret, verifyHmacSha256Hex };

export const VAULT_SIGNING_SECRET_ENV_VARS = [
  "E2EE_VAULT_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

const AES_256_KEY_BYTES = 32;
const GCM_IV_BYTES = 12;
const GCM_AUTH_TAG_BYTES = 16;

export function resolveVaultSigningSecret(): string {
  return resolveSigningSecret(VAULT_SIGNING_SECRET_ENV_VARS);
}

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

function normalizeAes256Key(keyMaterial: Buffer | string): Buffer {
  if (Buffer.isBuffer(keyMaterial)) {
    if (keyMaterial.length !== AES_256_KEY_BYTES) {
      throw new Error(
        `AES-256-GCM key must be exactly ${AES_256_KEY_BYTES} bytes (received ${keyMaterial.length}).`,
      );
    }
    return keyMaterial;
  }

  const trimmed = keyMaterial.trim();
  if (/^[a-fA-F0-9]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }

  const decoded = Buffer.from(trimmed, "base64");
  if (decoded.length === AES_256_KEY_BYTES) {
    return decoded;
  }

  throw new Error(
    "AES-256-GCM key must be a 32-byte Buffer, 64-char hex string, or 32-byte base64 string.",
  );
}

export function generateAes256Key(): Buffer {
  return randomBytes(AES_256_KEY_BYTES);
}

/**
 * Seals plaintext into an authenticated AES-256-GCM envelope with a random 96-bit IV
 * and SHA-256 ciphertext digest.
 */
export function sealAes256GcmEnvelope(
  plaintext: string | Buffer,
  keyMaterial: Buffer | string,
  aad?: string,
): SealedEnvelope {
  const key = normalizeAes256Key(keyMaterial);
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);

  if (aad !== undefined) {
    cipher.setAAD(Buffer.from(aad, "utf8"));
  }

  const plaintextBuf = Buffer.isBuffer(plaintext)
    ? plaintext
    : Buffer.from(plaintext, "utf8");
  const ciphertextBuf = Buffer.concat([
    cipher.update(plaintextBuf),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  const ciphertextHash = sha256Hex(ciphertextBuf);

  return {
    algorithm: "AES-256-GCM",
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    ciphertext: ciphertextBuf.toString("base64"),
    ...(aad !== undefined ? { aad } : {}),
    ciphertextHash,
  };
}

/**
 * Verifies ciphertext digest and GCM authentication tag before returning decrypted plaintext.
 * Rejects any ciphertext, IV, auth tag, AAD, or key tampering.
 */
export function openAes256GcmEnvelope(
  envelope: SealedEnvelope,
  keyMaterial: Buffer | string,
  expectedAad?: string,
): Buffer {
  if (envelope.algorithm !== "AES-256-GCM") {
    throw new Error(`Unsupported envelope algorithm: ${envelope.algorithm}`);
  }

  const key = normalizeAes256Key(keyMaterial);
  const iv = Buffer.from(envelope.iv, "base64");
  const authTag = Buffer.from(envelope.authTag, "base64");
  const ciphertextBuf = Buffer.from(envelope.ciphertext, "base64");

  if (iv.length !== GCM_IV_BYTES) {
    throw new Error(
      `Invalid AES-256-GCM IV length: expected ${GCM_IV_BYTES} bytes, got ${iv.length}.`,
    );
  }
  if (authTag.length !== GCM_AUTH_TAG_BYTES) {
    throw new Error(
      `Invalid AES-256-GCM authTag length: expected ${GCM_AUTH_TAG_BYTES} bytes, got ${authTag.length}.`,
    );
  }

  const actualHash = Buffer.from(sha256Hex(ciphertextBuf), "utf8");
  const expectedHash = Buffer.from(
    envelope.ciphertextHash.toLowerCase(),
    "utf8",
  );
  if (
    actualHash.length !== expectedHash.length ||
    !timingSafeEqual(actualHash, expectedHash)
  ) {
    throw new Error(
      "Ciphertext integrity check failed: SHA-256 digest mismatch.",
    );
  }

  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);

  const aadToUse = expectedAad !== undefined ? expectedAad : envelope.aad;
  if (aadToUse !== undefined) {
    decipher.setAAD(Buffer.from(aadToUse, "utf8"));
  }

  return Buffer.concat([decipher.update(ciphertextBuf), decipher.final()]);
}

export interface AuditChecksumInput {
  teamId: string;
  idempotencyKey: string;
  vaultId: string;
  keyWrapAlgo: string;
  ciphertextHash: string;
  rebacDecision: string;
  actorPrincipal: string;
  status: string;
  version: number;
}

export function canonicalizeAuditChecksumPayload(
  input: AuditChecksumInput,
): string {
  return JSON.stringify({
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    vaultId: input.vaultId,
    keyWrapAlgo: input.keyWrapAlgo,
    ciphertextHash: input.ciphertextHash.toLowerCase(),
    rebacDecision: input.rebacDecision,
    actorPrincipal: input.actorPrincipal,
    status: input.status,
    version: input.version,
  });
}

export function computeVaultAuditChecksum(
  input: AuditChecksumInput,
  secret?: string,
): string {
  const resolvedSecret = secret ?? resolveVaultSigningSecret();
  const payload = canonicalizeAuditChecksumPayload(input);
  return computeHmacSha256Hex(payload, resolvedSecret);
}

export function verifyVaultAuditChecksum(
  input: AuditChecksumInput,
  expectedChecksum: string,
  secret?: string,
): boolean {
  const resolvedSecret = secret ?? resolveVaultSigningSecret();
  const payload = canonicalizeAuditChecksumPayload(input);
  return verifyHmacSha256Hex(payload, expectedChecksum, resolvedSecret);
}
