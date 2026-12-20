import { createHmac, timingSafeEqual } from "node:crypto";
import { AiRouterDlpError } from "./types";

export const DEFAULT_SIGNING_SECRET_ENV_KEYS = [
  "DOCUSEND_AI_ROUTER_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export function resolveSigningSecret(
  envKeys: readonly string[] = DEFAULT_SIGNING_SECRET_ENV_KEYS,
  env: NodeJS.ProcessEnv = process.env,
): string {
  for (const key of envKeys) {
    const value = env[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }

  throw new AiRouterDlpError(
    "MISSING_SIGNING_SECRET",
    500,
    `Signing secret is not configured. Set one of: ${envKeys.join(", ")}`,
  );
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  const entries = sortedKeys.map(
    (key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`,
  );
  return `{${entries.join(",")}}`;
}

export function computeAuditChecksum(
  payload: unknown,
  options?: {
    secret?: string;
    envKeys?: readonly string[];
    env?: NodeJS.ProcessEnv;
  },
): string {
  const secret =
    options?.secret !== undefined
      ? options.secret
      : resolveSigningSecret(options?.envKeys, options?.env);

  if (!secret || secret.trim().length === 0) {
    throw new AiRouterDlpError(
      "MISSING_SIGNING_SECRET",
      500,
      "Signing secret cannot be empty",
    );
  }

  const serialized = canonicalJson(payload);
  return createHmac("sha256", secret).update(serialized, "utf8").digest("hex");
}

export function verifyAuditChecksum(
  payload: unknown,
  expectedHex: string,
  options?: {
    secret?: string;
    envKeys?: readonly string[];
    env?: NodeJS.ProcessEnv;
  },
): boolean {
  if (!expectedHex || typeof expectedHex !== "string") {
    return false;
  }

  const computedHex = computeAuditChecksum(payload, options);
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  const computedBuf = Buffer.from(computedHex, "utf8");

  if (expectedBuf.length !== computedBuf.length) {
    return false;
  }

  return timingSafeEqual(expectedBuf, computedBuf);
}
