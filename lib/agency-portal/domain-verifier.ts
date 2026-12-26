import { createHmac, timingSafeEqual } from "node:crypto";

import { AgencyPortalError } from "./types";

export const DNS_TXT_RECORD_PREFIX = "docusend-agency-verify=";

function verificationKey() {
  const key =
    process.env.AGENCY_PORTAL_VERIFICATION_SECRET ||
    process.env.NEXTAUTH_SECRET;
  if (!key)
    throw new AgencyPortalError(
      503,
      "MISSING_SECRET",
      "Configure agency domain verification.",
    );
  return key;
}

const RESERVED_TLDS = new Set<string>([
  "local",
  "localhost",
  "internal",
  "lan",
  "home",
  "corp",
  "intranet",
  "arpa",
  "example",
  "invalid",
  "test",
  "localdomain",
]);

const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ALPHA_TLD_PATTERN = /^[a-z]{2,63}$/;
const PUNYCODE_TLD_PATTERN = /^xn--[a-z0-9]{2,59}$/;

/**
 * Validates and normalizes an RFC 1123 public DNS hostname.
 * Rejects localhost, IPv4/IPv6 literals, internal/reserved TLDs, and path/URL characters.
 */
export function validateHostname(rawHostname: string): string {
  if (typeof rawHostname !== "string") {
    throw new AgencyPortalError(
      400,
      "INVALID_HOSTNAME",
      "Hostname must be a string.",
    );
  }

  const trimmed = rawHostname.trim().toLowerCase();
  if (trimmed.length === 0) {
    throw new AgencyPortalError(
      400,
      "INVALID_HOSTNAME",
      "Hostname cannot be empty.",
    );
  }

  if (
    trimmed.indexOf("/") !== -1 ||
    trimmed.indexOf("\\") !== -1 ||
    trimmed.indexOf("..") !== -1 ||
    trimmed.indexOf("?") !== -1 ||
    trimmed.indexOf("#") !== -1 ||
    trimmed.indexOf("@") !== -1 ||
    trimmed.indexOf(":") !== -1 ||
    trimmed.indexOf("[") !== -1 ||
    trimmed.indexOf("]") !== -1 ||
    /\s/.test(trimmed)
  ) {
    throw new AgencyPortalError(
      400,
      "INVALID_HOSTNAME",
      "Hostname contains forbidden characters or path segments.",
    );
  }

  const normalized = trimmed.endsWith(".")
    ? trimmed.slice(0, trimmed.length - 1)
    : trimmed;

  if (normalized.length === 0 || normalized.length > 253) {
    throw new AgencyPortalError(
      400,
      "INVALID_HOSTNAME",
      "Hostname length must be between 1 and 253 characters.",
    );
  }

  if (normalized === "localhost" || IPV4_PATTERN.test(normalized)) {
    throw new AgencyPortalError(
      400,
      "INVALID_HOSTNAME",
      "Localhost and IP address literals are not allowed as custom domains.",
    );
  }

  const labels = normalized.split(".");
  if (labels.length < 2) {
    throw new AgencyPortalError(
      400,
      "INVALID_HOSTNAME",
      "Hostname must be a fully qualified domain name with at least two labels.",
    );
  }

  for (let i = 0; i < labels.length; i += 1) {
    const label = labels[i];
    if (!LABEL_PATTERN.test(label)) {
      throw new AgencyPortalError(
        400,
        "INVALID_HOSTNAME",
        `Hostname label "${label}" violates RFC 1123 rules.`,
      );
    }
  }

  const tld = labels[labels.length - 1];
  if (RESERVED_TLDS.has(tld)) {
    throw new AgencyPortalError(
      400,
      "INVALID_HOSTNAME",
      `Internal or reserved TLD ".${tld}" is not permitted.`,
    );
  }

  if (!ALPHA_TLD_PATTERN.test(tld) && !PUNYCODE_TLD_PATTERN.test(tld)) {
    throw new AgencyPortalError(
      400,
      "INVALID_HOSTNAME",
      `Top-level domain ".${tld}" is not valid.`,
    );
  }

  return normalized;
}

/**
 * Generates a deterministic HMAC-SHA256 DNS TXT verification token for a team and hostname.
 */
export function createDnsVerificationToken(
  teamId: string,
  hostname: string,
  secret?: string,
): string {
  const cleanTeamId = teamId.trim();
  if (cleanTeamId.length === 0) {
    throw new AgencyPortalError(
      400,
      "INVALID_INPUT",
      "Team ID is required to generate a verification token.",
    );
  }

  const normalizedHostname = validateHostname(hostname);
  const hmacKey = secret && secret.length > 0 ? secret : verificationKey();

  const digest = createHmac("sha256", hmacKey)
    .update(`v1:${cleanTeamId}:${normalizedHostname}`)
    .digest("hex");

  return `${DNS_TXT_RECORD_PREFIX}${digest}`;
}

/**
 * Generates a team-specific pending verification token before a custom domain is configured.
 */
export function createPendingVerificationToken(
  teamId: string,
  secret?: string,
): string {
  const cleanTeamId = teamId.trim();
  if (cleanTeamId.length === 0) {
    throw new AgencyPortalError(
      400,
      "INVALID_INPUT",
      "Team ID is required to generate a verification token.",
    );
  }

  const hmacKey = secret && secret.length > 0 ? secret : verificationKey();

  const digest = createHmac("sha256", hmacKey)
    .update(`v1:${cleanTeamId}:pending-custom-domain`)
    .digest("hex");

  return `${DNS_TXT_RECORD_PREFIX}${digest}`;
}

function normalizeTxtValue(rawRecord: string): string {
  const trimmed = rawRecord.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, trimmed.length - 1).trim();
  }
  return trimmed;
}

/**
 * Performs constant-time verification of DNS TXT records against the expected token.
 */
export function verifyDnsTxtRecord(
  expectedToken: string,
  dnsRecords: readonly string[],
): boolean {
  if (
    typeof expectedToken !== "string" ||
    expectedToken.trim().length === 0 ||
    !Array.isArray(dnsRecords) ||
    dnsRecords.length === 0
  ) {
    return false;
  }

  const expectedBuffer = Buffer.from(expectedToken.trim(), "utf8");
  let matched = false;

  for (let i = 0; i < dnsRecords.length; i += 1) {
    const candidate = dnsRecords[i];
    if (typeof candidate !== "string") {
      continue;
    }
    const candidateBuffer = Buffer.from(normalizeTxtValue(candidate), "utf8");
    if (candidateBuffer.length !== expectedBuffer.length) {
      continue;
    }
    if (timingSafeEqual(expectedBuffer, candidateBuffer)) {
      matched = true;
    }
  }

  return matched;
}
