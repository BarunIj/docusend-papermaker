import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { WatermarkError } from "./types";

const AES_GCM_VERSION = "v1";
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;

function assertSecret(secret: string): void {
  if (typeof secret !== "string" || secret.trim().length === 0) {
    throw new WatermarkError({
      code: "VALIDATION_ERROR",
      httpStatus: 400,
      message: "Cryptographic secret must be a non-empty string",
    });
  }
}

function deriveAes256Key(secret: string): Buffer {
  assertSecret(secret);
  return createHash("sha256").update(secret, "utf8").digest();
}

export function signForensicWatermark(payload: string, secret: string): string {
  assertSecret(secret);
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

export function verifyForensicWatermark(
  payload: string,
  signature: string,
  secret: string,
): boolean {
  assertSecret(secret);
  if (typeof signature !== "string" || signature.length === 0) {
    return false;
  }
  const expectedHex = signForensicWatermark(payload, secret);
  if (
    !/^[0-9a-f]+$/i.test(signature) ||
    signature.length !== expectedHex.length
  ) {
    return false;
  }
  const actualBuf = Buffer.from(signature, "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function encryptForensicPayload(
  plaintext: string,
  secret: string,
): string {
  const key = deriveAes256Key(secret);
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return [
    AES_GCM_VERSION,
    iv.toString("base64url"),
    authTag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
}

export function decryptForensicPayload(
  ciphertext: string,
  secret: string,
): string {
  const key = deriveAes256Key(secret);
  if (typeof ciphertext !== "string") {
    throw new WatermarkError({
      code: "TAMPERED_PAYLOAD",
      httpStatus: 400,
      message: "Encrypted forensic payload must be a string",
    });
  }

  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== AES_GCM_VERSION) {
    throw new WatermarkError({
      code: "TAMPERED_PAYLOAD",
      httpStatus: 400,
      message: "Malformed encrypted forensic payload envelope",
    });
  }

  const iv = Buffer.from(parts[1], "base64url");
  const authTag = Buffer.from(parts[2], "base64url");
  const encrypted = Buffer.from(parts[3], "base64url");

  if (iv.length !== AES_GCM_IV_BYTES || authTag.length !== AES_GCM_TAG_BYTES) {
    throw new WatermarkError({
      code: "TAMPERED_PAYLOAD",
      httpStatus: 400,
      message: "Invalid AES-256-GCM IV or authentication tag length",
    });
  }

  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    throw new WatermarkError({
      code: "TAMPERED_PAYLOAD",
      httpStatus: 400,
      message:
        "Forensic payload decryption or authentication tag verification failed",
    });
  }
}

export function hashViewerIdentity(
  emailOrId: string,
  tenantId: string,
): string {
  const normalizedIdentity = emailOrId.trim().toLowerCase();
  const normalizedTenant = tenantId.trim();
  if (!normalizedIdentity || !normalizedTenant) {
    throw new WatermarkError({
      code: "VALIDATION_ERROR",
      httpStatus: 400,
      message: "Viewer identity and tenantId are required for hashing",
    });
  }
  return createHash("sha256")
    .update(`${normalizedTenant}:${normalizedIdentity}`, "utf8")
    .digest("hex");
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = canonicalizeValue(record[key]);
    }
    return sorted;
  }
  return value;
}

export function computePolicyChecksum(fields: Record<string, unknown>): string {
  const canonical = JSON.stringify(canonicalizeValue(fields));
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function buildForensicSigningInput(params: {
  teamId: string;
  policyId: string;
  viewerHash: string;
  encryptedForensicPayload: string;
}): string {
  return `${params.teamId}.${params.policyId}.${params.viewerHash}.${params.encryptedForensicPayload}`;
}
