import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

const SIGNING_ENV_VARS = [
  "DOCUSEND_API_SDK_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalize(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`)
    .join(",")}}`;
}

export function generateApiKeyGrant(): {
  plainKey: string;
  keyPrefix: string;
  keyHash: string;
} {
  const token = randomBytes(24).toString("base64url");
  const plainKey = `ds_v1_${token}`;
  const keyPrefix = plainKey.slice(0, 14);
  const keyHash = hashApiKey(plainKey);
  return { plainKey, keyPrefix, keyHash };
}

export function hashApiKey(plainKey: string): string {
  return createHash("sha256").update(plainKey, "utf8").digest("hex");
}

export function verifyApiKeyHash(
  plainKey: string,
  expectedHash: string,
): boolean {
  const computed = Buffer.from(hashApiKey(plainKey), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  if (computed.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(computed, expected);
}

export function signApiSdkChecksum(
  payload: Record<string, unknown>,
  secretOverride?: string,
): string {
  const secret = secretOverride ?? resolveSigningSecret(SIGNING_ENV_VARS);
  return computeHmacSha256Hex(canonicalize(payload), secret);
}

export function verifyApiSdkChecksum(
  payload: Record<string, unknown>,
  expectedChecksum: string,
  secretOverride?: string,
): boolean {
  const secret = secretOverride ?? resolveSigningSecret(SIGNING_ENV_VARS);
  return verifyHmacSha256Hex(canonicalize(payload), expectedChecksum, secret);
}
