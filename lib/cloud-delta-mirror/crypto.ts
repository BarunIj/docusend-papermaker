import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  EnvConfigError,
  resolveSigningSecret,
} from "@/lib/api/v2/docusend-env";

export { EnvConfigError, resolveSigningSecret };

export const CLOUD_DELTA_MIRROR_SECRET_ENV_VARS = [
  "CLOUD_DELTA_MIRROR_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export function resolveCloudDeltaMirrorSecret(): string {
  return resolveSigningSecret(CLOUD_DELTA_MIRROR_SECRET_ENV_VARS);
}

export function generateMirrorId(): string {
  return randomUUID();
}

export function computeSha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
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
  const entries = sortedKeys.map(
    (key) => `${JSON.stringify(key)}:${canonicalizeJson(obj[key])}`,
  );
  return `{${entries.join(",")}}`;
}

export function computeDeltaManifestChecksumHex(
  entries: Array<{ path: string; content: string }>,
): string {
  const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
  const canonical = sorted
    .map((entry) => `${entry.path}:${computeSha256Hex(entry.content)}`)
    .join("\n");
  return computeSha256Hex(canonical);
}

export function computeHmacSha256Hex(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

export function verifyHmacSha256Hex(
  payload: string,
  expectedHex: string,
  secret: string,
): boolean {
  const actualHex = computeHmacSha256Hex(payload, secret);
  const actualBuf = Buffer.from(actualHex, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export interface UsageEventHashPayload {
  teamId: string;
  jobId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  metadataJson: Record<string, unknown>;
}

export function computeUsageEventHash(
  payload: UsageEventHashPayload,
  secret: string,
): string {
  return computeHmacSha256Hex(canonicalizeJson(payload), secret);
}

export function verifyUsageEventHash(
  payload: UsageEventHashPayload,
  expectedHash: string,
  secret: string,
): boolean {
  return verifyHmacSha256Hex(canonicalizeJson(payload), expectedHash, secret);
}
