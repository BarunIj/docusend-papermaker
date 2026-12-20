import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  DEAL_PASS_SIGNING_SECRET_KEYS,
  DealPassError,
  EnvConfigError,
} from "./types";

const FORBIDDEN_PCI_KEYS = new Set([
  "pan",
  "cardnumber",
  "card_number",
  "creditcard",
  "credit_card",
  "ccnumber",
  "cc_number",
  "cvv",
  "cvc",
  "cvv2",
  "cvc2",
  "securitycode",
  "security_code",
  "cardpin",
  "pin",
  "track1",
  "track2",
  "trackdata",
  "track_data",
  "expiry",
  "expiration",
  "expmonth",
  "exp_month",
  "expyear",
  "exp_year",
  "cardexpiry",
  "card_expiry",
]);

const CARD_NUMBER_SEQUENCE_REGEX = /\b(?:\d[ -]?){13,19}\b/g;

export function resolveSigningSecret(
  keys: readonly string[] = DEAL_PASS_SIGNING_SECRET_KEYS,
  env: Record<string, string | undefined> = process.env,
): string {
  for (const key of keys) {
    const value = env[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  throw new EnvConfigError(
    `Missing required signing secret. Set one of: ${keys.join(", ")}.`,
  );
}

export function computeSha256Hex(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export function computeHmacSha256Hex(payload: string, secret: string): string {
  if (!secret || !secret.trim()) {
    throw new EnvConfigError("Signing secret cannot be empty.");
  }
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

export function verifyHmacSha256Hex(
  payload: string,
  signatureHex: string,
  secret: string,
): boolean {
  if (
    typeof signatureHex !== "string" ||
    !/^[0-9a-fA-F]{64}$/.test(signatureHex)
  ) {
    return false;
  }
  const expectedHex = computeHmacSha256Hex(payload, secret);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = Buffer.from(signatureHex.toLowerCase(), "hex");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

export function computeCanonicalWebhookPayload(input: {
  event: string;
  teamId: string;
  dealId: string;
  skuCode: string;
  priceCents: number;
  currency: string;
  startsAt: Date;
  expiresAt: Date;
  invoiceProviderRef: string | null;
}): string {
  return JSON.stringify({
    event: input.event,
    provider: "invoice_ninja_r20",
    teamId: input.teamId,
    dealId: input.dealId,
    skuCode: input.skuCode,
    priceCents: input.priceCents,
    currency: input.currency,
    startsAt: input.startsAt.toISOString(),
    expiresAt: input.expiresAt.toISOString(),
    invoiceProviderRef: input.invoiceProviderRef ?? null,
  });
}

export function computeUsageEventHash(input: {
  teamId: string;
  passId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  metadataJson: Record<string, unknown>;
}): string {
  const canonical = JSON.stringify({
    teamId: input.teamId,
    passId: input.passId,
    actorId: input.actorId,
    eventType: input.eventType,
    units: input.units,
    idempotencyKey: input.idempotencyKey,
    metadataJson: sortObjectKeys(input.metadataJson),
  });
  return computeSha256Hex(canonical);
}

function sortObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortObjectKeys);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortObjectKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function generateIdempotencyKey(): string {
  return randomUUID();
}

function passesLuhnCheck(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) {
      return false;
    }
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum > 0 && sum % 10 === 0;
}

/**
 * Enforces PCI-free handling for R20 Invoice Ninja metered payloads.
 * Rejects any raw card PAN, CVV/CVC, track data, or expiry fields with HTTP 400.
 */
export function assertPciFree(value: unknown, path = "payload"): void {
  if (value === null || value === undefined) {
    return;
  }
  if (typeof value === "string") {
    const matches = value.match(CARD_NUMBER_SEQUENCE_REGEX);
    if (matches) {
      for (const candidate of matches) {
        const digits = candidate.replace(/[ -]/g, "");
        if (
          digits.length >= 13 &&
          digits.length <= 19 &&
          passesLuhnCheck(digits)
        ) {
          throw new DealPassError(
            400,
            "PCI_DATA_FORBIDDEN",
            `Raw payment card number detected at ${path}. Only PCI-free Invoice Ninja references are allowed.`,
          );
        }
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertPciFree(item, `${path}[${index}]`));
    return;
  }
  if (typeof value === "object") {
    for (const [key, entry] of Object.entries(
      value as Record<string, unknown>,
    )) {
      const normalized = key.replace(/[^a-zA-Z0-9_]/g, "").toLowerCase();
      if (FORBIDDEN_PCI_KEYS.has(normalized)) {
        throw new DealPassError(
          400,
          "PCI_DATA_FORBIDDEN",
          `Forbidden PCI field "${key}" detected at ${path}.${key}. Use tokenized Invoice Ninja references instead.`,
        );
      }
      assertPciFree(entry, `${path}.${key}`);
    }
  }
}
