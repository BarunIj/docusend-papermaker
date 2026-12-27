import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { CrmSyncError } from "./types";

const AES_ALGORITHM = "aes-256-gcm";
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const ENVELOPE_PREFIX = "v1";
const SIGNATURE_PREFIX = "sha256=";

function deriveEncryptionKey(masterKey?: string): Buffer {
  const rawKey = masterKey ?? process.env.CRM_SYNC_ENCRYPTION_KEY;
  if (!rawKey || rawKey.trim().length < 16) {
    throw new CrmSyncError(
      500,
      "ENCRYPTION_KEY_MISSING",
      "CRM sync encryption key must be configured with at least 16 characters.",
    );
  }
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  return createHash("sha256").update(trimmed, "utf8").digest();
}

export function encryptSecret(plaintext: string, masterKey?: string): string {
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new CrmSyncError(
      400,
      "INVALID_SECRET",
      "Secret value to encrypt must be a non-empty string.",
    );
  }

  const key = deriveEncryptionKey(masterKey);
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(AES_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });

  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    ENVELOPE_PREFIX,
    iv.toString("base64"),
    authTag.toString("base64"),
    encrypted.toString("base64"),
  ].join(":");
}

export function decryptSecret(ciphertext: string, masterKey?: string): string {
  if (typeof ciphertext !== "string" || ciphertext.length === 0) {
    throw new CrmSyncError(
      400,
      "INVALID_CIPHERTEXT",
      "Encrypted secret must be a non-empty string.",
    );
  }

  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== ENVELOPE_PREFIX) {
    throw new CrmSyncError(
      400,
      "INVALID_CIPHERTEXT_FORMAT",
      "Encrypted secret does not match expected AES-256-GCM envelope format.",
    );
  }

  const iv = Buffer.from(parts[1], "base64");
  const authTag = Buffer.from(parts[2], "base64");
  const payload = Buffer.from(parts[3], "base64");

  if (
    iv.length !== IV_LENGTH_BYTES ||
    authTag.length !== AUTH_TAG_LENGTH_BYTES
  ) {
    throw new CrmSyncError(
      400,
      "INVALID_CIPHERTEXT_LENGTH",
      "Encrypted secret has invalid IV or authentication tag length.",
    );
  }

  const key = deriveEncryptionKey(masterKey);
  try {
    const decipher = createDecipheriv(AES_ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([
      decipher.update(payload),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    throw new CrmSyncError(
      400,
      "DECRYPTION_FAILED",
      "Failed to decrypt secret: authentication tag verification failed.",
    );
  }
}

export function computePayloadHash(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export function signWebhookPayload(payload: string, secret: string): string {
  if (typeof secret !== "string" || secret.length === 0) {
    throw new CrmSyncError(
      400,
      "INVALID_SIGNING_SECRET",
      "Webhook signing secret must be a non-empty string.",
    );
  }
  const digest = createHmac("sha256", secret)
    .update(payload, "utf8")
    .digest("hex");
  return `${SIGNATURE_PREFIX}${digest}`;
}

export function verifyWebhookSignature(
  payload: string,
  secret: string,
  signatureHeader: string,
): boolean {
  if (
    typeof payload !== "string" ||
    typeof secret !== "string" ||
    secret.length === 0 ||
    typeof signatureHeader !== "string" ||
    !signatureHeader.startsWith(SIGNATURE_PREFIX)
  ) {
    return false;
  }

  const expected = signWebhookPayload(payload, secret);
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(signatureHeader, "utf8");

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return timingSafeEqual(expectedBuf, providedBuf);
}
