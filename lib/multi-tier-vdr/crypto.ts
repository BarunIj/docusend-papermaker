import { createHmac, timingSafeEqual } from "node:crypto";

function canonicalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort();
    const out: Record<string, unknown> = Object.create(null);
    for (const key of sortedKeys) {
      const entry = record[key];
      if (entry !== undefined) {
        out[key] = canonicalizeValue(entry);
      }
    }
    return out;
  }
  return value;
}

export function serializeCanonicalPayload(payload: unknown): string {
  return JSON.stringify(canonicalizeValue(payload));
}

export function computeVdrChecksum(payload: unknown, secret: string): string {
  if (!secret || secret.trim().length === 0) {
    throw new Error("VDR HMAC secret must be a non-empty string.");
  }
  const canonical = serializeCanonicalPayload(payload);
  return createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/i;

export function verifyVdrChecksum(
  payload: unknown,
  signature: string,
  secret: string,
): boolean {
  if (
    typeof signature !== "string" ||
    !HEX_SHA256_PATTERN.test(signature) ||
    !secret ||
    secret.trim().length === 0
  ) {
    return false;
  }
  const expectedHex = computeVdrChecksum(payload, secret);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = Buffer.from(signature, "hex");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}
