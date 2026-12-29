import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";
import type { PostCloseVaultRecord } from "./types";

export const POST_CLOSE_VAULT_SECRET_ENV_VARS = [
  "POST_CLOSE_VAULT_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export function resolvePostCloseVaultSecret(): string {
  return resolveSigningSecret(POST_CLOSE_VAULT_SECRET_ENV_VARS);
}

export function sha256Hex(payload: string | Buffer): string {
  return createHash("sha256").update(payload).digest("hex");
}

export function isValidSha256Hex(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test(value.trim());
}

export function normalizeSha256Digest(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (isValidSha256Hex(trimmed)) {
    return trimmed;
  }
  return sha256Hex(trimmed);
}

export function computeHmacHex(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

export function verifyHmacHex(
  payload: string,
  expectedHex: string,
  secret: string,
): boolean {
  const actualHex = computeHmacHex(payload, secret);
  const actualBuf = Buffer.from(actualHex, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function generateVaultId(): string {
  return `pcv_${randomUUID().replace(/-/g, "")}`;
}

export function generateEventId(): string {
  return `pce_${randomUUID().replace(/-/g, "")}`;
}

export function generateIdempotencyFallback(prefix = "evt"): string {
  return `${prefix}_${randomUUID()}`;
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj).sort();
  return `{${sortedKeys
    .map((key) => `${JSON.stringify(key)}:${canonicalizeJson(obj[key])}`)
    .join(",")}}`;
}

export function signVaultRecord(
  record: Pick<
    PostCloseVaultRecord,
    | "id"
    | "teamId"
    | "dealId"
    | "status"
    | "storageTier"
    | "wormSealed"
    | "wormRetentionUntil"
    | "closingBinderDigest"
    | "covenantsJson"
    | "earnoutMilestonesJson"
    | "version"
  >,
  secret: string,
): string {
  const payload = canonicalizeJson({
    id: record.id,
    teamId: record.teamId,
    dealId: record.dealId,
    status: record.status,
    storageTier: record.storageTier,
    wormSealed: record.wormSealed,
    wormRetentionUntil: record.wormRetentionUntil.toISOString(),
    closingBinderDigest: record.closingBinderDigest,
    covenantsJson: record.covenantsJson,
    earnoutMilestonesJson: record.earnoutMilestonesJson,
    version: record.version,
  });
  return computeHmacHex(payload, secret);
}

export function computeUsageEventHash(
  params: {
    teamId: string;
    vaultId: string | null;
    actorId: string;
    eventType: string;
    units: number;
    idempotencyKey: string;
    metadataJson: Record<string, unknown>;
  },
  secret: string,
): string {
  const payload = canonicalizeJson(params);
  return computeHmacHex(payload, secret);
}
