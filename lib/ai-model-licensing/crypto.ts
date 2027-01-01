import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { EnvConfigError } from "./types";

export const DEFAULT_SIGNING_SECRET_ENV_KEYS = [
  "AI_MODEL_LICENSING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export function resolveSigningSecret(
  envKeys: readonly string[] = DEFAULT_SIGNING_SECRET_ENV_KEYS,
  env: Record<string, string | undefined> = process.env,
): string {
  for (const key of envKeys) {
    const raw = env[key];
    if (typeof raw === "string" && raw.trim().length > 0) {
      return raw.trim();
    }
  }
  throw new EnvConfigError(
    `Missing signing secret. Configure one of: ${envKeys.join(", ")}.`,
  );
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
  const entries = keys.map(
    (key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`,
  );
  return `{${entries.join(",")}}`;
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function hmacSha256Hex(secret: string, input: string): string {
  return createHmac("sha256", secret).update(input, "utf8").digest("hex");
}

export function safeCompareHex(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") {
    return false;
  }
  if (a.length !== b.length || a.length === 0 || a.length % 2 !== 0) {
    return false;
  }
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length || bufA.length === 0) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function generateUuid(): string {
  return randomUUID();
}

export function computeAuditDigestHex(
  secret: string,
  payload: {
    teamId: string;
    modelId: string;
    modality: string;
    weightLicense: string;
    commercialSafe: boolean;
    deploymentTier: string;
    vramGb: number;
    costPer1kDocsUsd: number;
    grossMarginPct: number;
    status: string;
    version: number;
  },
): string {
  const canonical = canonicalizeJson(payload);
  return hmacSha256Hex(secret, canonical);
}

export function computeUsageEventHash(
  secret: string,
  payload: {
    teamId: string;
    auditId: string | null;
    actorId: string;
    eventType: string;
    units: number;
    idempotencyKey: string;
    metadataJson: Record<string, unknown>;
  },
): string {
  const canonical = canonicalizeJson(payload);
  const digest = sha256Hex(canonical);
  return hmacSha256Hex(secret, `${payload.teamId}:${digest}`);
}
