import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";

export const AGENCY_PORTAL_SIGNING_SECRET_ENV_VARS = [
  "AGENCY_PORTAL_SIGNING_SECRET",
  "AGENCY_PORTAL_VERIFICATION_SECRET",
];

function resolveSecret(secret?: string): string {
  if (typeof secret === "string" && secret.trim().length > 0) {
    return secret.trim();
  }
  return resolveSigningSecret(AGENCY_PORTAL_SIGNING_SECRET_ENV_VARS);
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = canonicalizeValue(record[key]);
  }
  return sorted;
}

function canonicalJson(payload: Record<string, unknown>): string {
  return JSON.stringify(canonicalizeValue(payload));
}

function timingSafeStringEqual(expected: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(actual, "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

export function generateAgencyPortalNonce(byteLength = 32): string {
  return randomBytes(byteLength).toString("hex");
}

export function hashAgencyPortalIdentifier(value: string): string {
  return createHash("sha256").update(value.trim(), "utf8").digest("hex");
}

export function deriveDomainVerificationToken(
  teamId: string,
  customDomain: string,
  secret?: string,
): string {
  const cleanTeamId = teamId.trim();
  const normalizedDomain = customDomain
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");
  if (cleanTeamId.length === 0 || normalizedDomain.length === 0) {
    throw new Error("teamId and customDomain are required.");
  }
  const signingSecret = resolveSecret(secret);
  const digest = createHmac("sha256", signingSecret)
    .update(
      `agency-domain-verify:v1:${cleanTeamId}:${normalizedDomain}`,
      "utf8",
    )
    .digest("hex");
  return `docusend-agency-verify=${digest}`;
}

export function verifyDomainVerificationToken(
  teamId: string,
  customDomain: string,
  token: string,
  secret?: string,
): boolean {
  if (typeof token !== "string" || token.trim().length === 0) {
    return false;
  }
  const expected = deriveDomainVerificationToken(teamId, customDomain, secret);
  return timingSafeStringEqual(expected, token.trim());
}

export function signAgencyPortalPayload(
  payload: Record<string, unknown>,
  secret?: string,
): string {
  const signingSecret = resolveSecret(secret);
  return createHmac("sha256", signingSecret)
    .update(canonicalJson(payload), "utf8")
    .digest("hex");
}

export function verifyAgencyPortalPayload(
  payload: Record<string, unknown>,
  signatureHex: string,
  secret?: string,
): boolean {
  if (typeof signatureHex !== "string" || signatureHex.trim().length === 0) {
    return false;
  }
  const expected = signAgencyPortalPayload(payload, secret);
  return timingSafeStringEqual(expected, signatureHex.trim().toLowerCase());
}
