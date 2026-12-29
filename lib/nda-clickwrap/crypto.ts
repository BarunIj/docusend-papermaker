import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const GENESIS_CHAIN_HASH = "0".repeat(64);

const HEX_64_REGEX = /^[0-9a-f]{64}$/i;

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const serialized = entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(",");
  return `{${serialized}}`;
}

export function computeChainEntryHash(
  previousHash: string,
  payload: Record<string, unknown>,
): string {
  const material = `${previousHash}:${canonicalJson(payload)}`;
  return sha256Hex(material);
}

export function signReceipt(entryHash: string, secret: string): string {
  if (!secret || secret.length === 0) {
    throw new Error("HMAC secret must be a non-empty string");
  }
  return createHmac("sha256", secret).update(entryHash, "utf8").digest("hex");
}

export function verifyReceiptSignature(
  entryHash: string,
  sig: string,
  secret: string,
): boolean {
  if (!secret || !sig || !HEX_64_REGEX.test(sig)) {
    return false;
  }
  const expected = signReceipt(entryHash, secret);
  const sigBuf = Buffer.from(sig.toLowerCase(), "hex");
  const expectedBuf = Buffer.from(expected.toLowerCase(), "hex");
  if (sigBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(sigBuf, expectedBuf);
}
