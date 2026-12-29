import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const PLUGIN_SIGNING_SECRET_ENV_VARS = [
  "PLUGIN_RUNTIME_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj).sort();
  const entries = sortedKeys.map(
    (key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`,
  );
  return `{${entries.join(",")}}`;
}

export function getPluginSigningSecret(): string {
  return resolveSigningSecret([...PLUGIN_SIGNING_SECRET_ENV_VARS]);
}

export function signAuditChecksum(
  payload: Record<string, unknown>,
  secret?: string,
): string {
  const effectiveSecret = secret ?? getPluginSigningSecret();
  return computeHmacSha256Hex(stableStringify(payload), effectiveSecret);
}

export function verifyAuditChecksum(
  payload: Record<string, unknown>,
  expectedChecksum: string,
  secret?: string,
): boolean {
  const effectiveSecret = secret ?? getPluginSigningSecret();
  return verifyHmacSha256Hex(
    stableStringify(payload),
    expectedChecksum,
    effectiveSecret,
  );
}
