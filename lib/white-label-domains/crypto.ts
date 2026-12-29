import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";

export const DOMAIN_SIGNING_SECRET_ENV_VARS = [
  "DOCUSEND_DOMAIN_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export const DNS_VERIFICATION_PREFIX = "docusend-verify=";

export function getDomainSigningSecret(): string {
  return resolveSigningSecret([...DOMAIN_SIGNING_SECRET_ENV_VARS]);
}

function hmacSha256Hex(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

function safeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`)
    .join(",")}}`;
}

export function generateDnsVerificationToken(params: {
  teamId: string;
  hostname: string;
  nonce?: string;
}): string {
  const secret = getDomainSigningSecret();
  const nonce = params.nonce ?? randomBytes(12).toString("hex");
  const normalizedHost = params.hostname.trim().toLowerCase();
  const canonical = `f08:dns-verify:v1:${params.teamId}:${normalizedHost}:${nonce}`;
  const mac = hmacSha256Hex(canonical, secret);
  return `${DNS_VERIFICATION_PREFIX}${nonce}.${mac}`;
}

export function verifyDnsVerificationToken(params: {
  teamId: string;
  hostname: string;
  expectedToken: string;
  presentedToken: string;
}): boolean {
  const secret = getDomainSigningSecret();
  const presented = params.presentedToken.trim();
  const expected = params.expectedToken.trim();

  if (!presented.startsWith(DNS_VERIFICATION_PREFIX)) return false;
  if (!safeEqualUtf8(presented, expected)) return false;

  const body = presented.slice(DNS_VERIFICATION_PREFIX.length);
  const dotIdx = body.indexOf(".");
  if (dotIdx <= 0 || dotIdx === body.length - 1) return false;

  const nonce = body.slice(0, dotIdx);
  const presentedMac = body.slice(dotIdx + 1);
  const normalizedHost = params.hostname.trim().toLowerCase();
  const canonical = `f08:dns-verify:v1:${params.teamId}:${normalizedHost}:${nonce}`;
  const recomputedMac = hmacSha256Hex(canonical, secret);

  return safeEqualUtf8(presentedMac, recomputedMac);
}

export interface AuditChecksumInput {
  teamId: string;
  hostname: string;
  verificationToken: string;
  dnsVerified: boolean;
  tlsStatus: string;
  isolateMemoryMb: number;
  isolateCpuMs: number;
  status: string;
  version: number;
  payloadJson: Record<string, unknown>;
}

export function computeDomainAuditChecksum(input: AuditChecksumInput): string {
  const secret = getDomainSigningSecret();
  const canonicalPayload = canonicalizeJson({
    teamId: input.teamId,
    hostname: input.hostname.trim().toLowerCase(),
    verificationToken: input.verificationToken,
    dnsVerified: input.dnsVerified,
    tlsStatus: input.tlsStatus,
    isolateMemoryMb: input.isolateMemoryMb,
    isolateCpuMs: input.isolateCpuMs,
    status: input.status,
    version: input.version,
    payloadJson: input.payloadJson,
  });
  return hmacSha256Hex(`f08:audit:v1:${canonicalPayload}`, secret);
}

export function verifyDomainAuditChecksum(
  input: AuditChecksumInput,
  expectedChecksum: string,
): boolean {
  const actual = computeDomainAuditChecksum(input);
  return safeEqualUtf8(actual, expectedChecksum.trim());
}

export function computeCertFingerprintSha256(params: {
  teamId: string;
  domainId: string;
  hostname: string;
  issuedAtIso: string;
}): string {
  const secret = getDomainSigningSecret();
  return hmacSha256Hex(
    `f08:cert:v1:${params.teamId}:${params.domainId}:${params.hostname}:${params.issuedAtIso}`,
    secret,
  );
}
