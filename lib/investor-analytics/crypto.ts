import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const DEFAULT_DEV_SECRET = "docusend-r35-f02-investor-analytics-hmac";

function resolveSecret(secret?: string): string {
  const value =
    secret ?? process.env.DOCUSEND_ANALYTICS_HMAC_SECRET ?? DEFAULT_DEV_SECRET;
  if (!value || value.length < 16) {
    throw new Error("Analytics HMAC secret must be at least 16 characters.");
  }
  return value;
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`)
    .join(",")}}`;
}

export function hashViewerForTenant(
  teamId: string,
  viewerIdentifier: string,
): string {
  return createHash("sha256")
    .update(`${teamId}:${viewerIdentifier.trim().toLowerCase()}`)
    .digest("hex");
}

export function computeAnalyticsChecksum(
  payload: Record<string, unknown>,
  secret?: string,
): string {
  return createHmac("sha256", resolveSecret(secret))
    .update(canonicalize(payload))
    .digest("hex");
}

export function verifyAnalyticsChecksum(
  payload: Record<string, unknown>,
  expectedHex: string,
  secret?: string,
): boolean {
  if (!expectedHex || !/^[0-9a-f]{64}$/i.test(expectedHex)) {
    return false;
  }
  const actualHex = computeAnalyticsChecksum(payload, secret);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = Buffer.from(actualHex, "hex");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}
