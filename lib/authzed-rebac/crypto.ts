import { createHmac, timingSafeEqual } from "node:crypto";
import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";
import { AUTHZED_SIGNING_ENV_VARS } from "./types";

export function resolveAuthzedSigningSecret(): string {
  return resolveSigningSecret([...AUTHZED_SIGNING_ENV_VARS]);
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries = keys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`);
  return `{${entries.join(",")}}`;
}

export interface IncidentChecksumPayload {
  teamId: string;
  idempotencyKey: string;
  zedToken: string;
  objectType: string;
  objectId: string;
  subjectId: string;
  relation: string;
  isolationDecision: string;
  status: string;
  version: number;
  payloadJson: Record<string, unknown>;
}

export function computeAuthzedHmacHex(
  payload: string,
  secret = resolveAuthzedSigningSecret(),
): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

export function verifyAuthzedHmacHex(
  payload: string,
  expectedHex: string,
  secret = resolveAuthzedSigningSecret(),
): boolean {
  if (!expectedHex || typeof expectedHex !== "string") {
    return false;
  }
  const actualHex = computeAuthzedHmacHex(payload, secret);
  const actualBuf = Buffer.from(actualHex, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function computeIncidentAuditChecksum(
  input: IncidentChecksumPayload,
  secret?: string,
): string {
  const resolvedSecret = secret ?? resolveAuthzedSigningSecret();
  const canonical = canonicalizeJson(input);
  return computeAuthzedHmacHex(canonical, resolvedSecret);
}

export function verifyIncidentAuditChecksum(
  input: IncidentChecksumPayload,
  expectedChecksum: string,
  secret?: string,
): boolean {
  const resolvedSecret = secret ?? resolveAuthzedSigningSecret();
  const canonical = canonicalizeJson(input);
  return verifyAuthzedHmacHex(canonical, expectedChecksum, resolvedSecret);
}
