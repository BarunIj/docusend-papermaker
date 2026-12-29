import { createHash } from "node:crypto";
import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

const SIGNING_ENV_VARS = [
  "DOCUSEND_SCIM_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export const GENESIS_AUDIT_HASH = "0".repeat(64);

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

export function computeChainedAuditHash(
  prevHash: string,
  payload: Record<string, unknown>,
): string {
  return createHash("sha256")
    .update(`${prevHash}:${canonicalize(payload)}`, "utf8")
    .digest("hex");
}

export function signScimChecksum(
  payload: Record<string, unknown>,
  secretOverride?: string,
): string {
  const secret = secretOverride ?? resolveSigningSecret(SIGNING_ENV_VARS);
  return computeHmacSha256Hex(canonicalize(payload), secret);
}

export function verifyScimChecksum(
  payload: Record<string, unknown>,
  expectedChecksum: string,
  secretOverride?: string,
): boolean {
  const secret = secretOverride ?? resolveSigningSecret(SIGNING_ENV_VARS);
  return verifyHmacSha256Hex(canonicalize(payload), expectedChecksum, secret);
}
