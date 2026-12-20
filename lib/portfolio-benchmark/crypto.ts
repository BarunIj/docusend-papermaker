import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

export const SIGNING_SECRET_ENV_KEYS = [
  "PORTFOLIO_BENCHMARK_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export class EnvConfigError extends Error {
  public readonly httpStatus = 500;
  public readonly code = "ENV_CONFIG_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "EnvConfigError";
  }
}

/**
 * Fail-closed secret resolver checking candidate environment variables in order.
 * Throws EnvConfigError (HTTP 500) if none is set to a non-empty value.
 */
export function resolveSigningSecret(
  envKeys: readonly string[] = SIGNING_SECRET_ENV_KEYS,
  env: NodeJS.ProcessEnv = process.env,
): string {
  for (const key of envKeys) {
    const raw = env[key];
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  throw new EnvConfigError(
    `Missing required signing secret. Set one of: ${envKeys.join(", ")}.`,
  );
}

/** Deterministic JSON serialization with recursively sorted object keys. */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj).sort();
  const entries = sortedKeys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`);
  return `{${entries.join(",")}}`;
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function computeCohortDigestHex(payload: {
  teamId: string;
  cohortName: string;
  fundingStage: string;
  sector: string;
  sampleSizeK: number;
  kAnonymityMin: number;
  medianSlideCount: number;
  medianDwellSeconds: number;
  p75DwellSeconds: number;
  closeRatePct: number;
}): string {
  return sha256Hex(canonicalJsonStringify(payload));
}

export function computeUsageEventHash(
  payload: {
    teamId: string;
    cohortId: string | null;
    actorId: string;
    eventType: string;
    units: number;
    idempotencyKey: string;
    metadataJson: Record<string, unknown>;
  },
  secret: string,
): string {
  return createHmac("sha256", secret)
    .update(canonicalJsonStringify(payload), "utf8")
    .digest("hex");
}

export function verifyHmacHex(
  payload: string,
  expectedHex: string,
  secret: string,
): boolean {
  const computedHex = createHmac("sha256", secret)
    .update(payload, "utf8")
    .digest("hex");
  const a = Buffer.from(computedHex, "hex");
  const b = Buffer.from(expectedHex, "hex");
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export function generateIdempotencyKey(): string {
  return randomUUID();
}
