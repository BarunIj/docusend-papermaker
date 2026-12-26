import crypto from "node:crypto";

import {
  BillingProvider,
  HeaderBag,
  ParsedWebhookEvent,
  PlanTier,
  UsageMeteringError,
  isPlanTier,
} from "./types";

const HEX_PATTERN = /^[0-9a-f]+$/i;
const DEFAULT_PADDLE_MAX_AGE_SECONDS = 300;

export function getHeaderValue(
  headers: HeaderBag,
  name: string,
): string | null {
  const target = name.toLowerCase();

  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    const val = headers.get(target);
    return val !== null && val.trim().length > 0 ? val.trim() : null;
  }

  const record = headers as Record<string, string | string[] | undefined>;
  const keys = Object.keys(record);
  for (const key of keys) {
    if (key.toLowerCase() === target) {
      const value = record[key];
      if (Array.isArray(value)) {
        const first = value[0];
        return first && first.trim().length > 0 ? first.trim() : null;
      }
      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim();
      }
    }
  }

  return null;
}

export function computeHmacSha256Hex(secret: string, payload: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(payload, "utf8")
    .digest("hex");
}

export function timingSafeHexEqual(
  expectedHex: string,
  actualHex: string,
): boolean {
  const a = expectedHex.trim().toLowerCase();
  const b = actualHex.trim().toLowerCase();

  if (
    a.length === 0 ||
    b.length === 0 ||
    a.length !== b.length ||
    a.length % 2 !== 0 ||
    !HEX_PATTERN.test(a) ||
    !HEX_PATTERN.test(b)
  ) {
    return false;
  }

  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length) {
    return false;
  }

  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyRazorpaySignature(
  rawBody: string,
  headers: HeaderBag,
  secret: string,
): void {
  if (!secret || secret.trim().length === 0) {
    throw new UsageMeteringError(
      401,
      "WEBHOOK_SECRET_MISSING",
      "Razorpay webhook signing secret is not configured.",
    );
  }

  const signature = getHeaderValue(headers, "x-razorpay-signature");
  if (!signature) {
    throw new UsageMeteringError(
      401,
      "INVALID_WEBHOOK_SIGNATURE",
      "Missing x-razorpay-signature header.",
    );
  }

  const expected = computeHmacSha256Hex(secret, rawBody);
  if (!timingSafeHexEqual(expected, signature)) {
    throw new UsageMeteringError(
      401,
      "INVALID_WEBHOOK_SIGNATURE",
      "Invalid Razorpay webhook signature.",
    );
  }
}

export function verifyLemonSqueezySignature(
  rawBody: string,
  headers: HeaderBag,
  secret: string,
): void {
  if (!secret || secret.trim().length === 0) {
    throw new UsageMeteringError(
      401,
      "WEBHOOK_SECRET_MISSING",
      "Lemon Squeezy webhook signing secret is not configured.",
    );
  }

  const signature = getHeaderValue(headers, "x-signature");
  if (!signature) {
    throw new UsageMeteringError(
      401,
      "INVALID_WEBHOOK_SIGNATURE",
      "Missing x-signature header.",
    );
  }

  const expected = computeHmacSha256Hex(secret, rawBody);
  if (!timingSafeHexEqual(expected, signature)) {
    throw new UsageMeteringError(
      401,
      "INVALID_WEBHOOK_SIGNATURE",
      "Invalid Lemon Squeezy webhook signature.",
    );
  }
}

export function verifyPaddleSignature(
  rawBody: string,
  headers: HeaderBag,
  secret: string,
  options?: { nowSeconds?: number; maxAgeSeconds?: number },
): void {
  if (!secret || secret.trim().length === 0) {
    throw new UsageMeteringError(
      401,
      "WEBHOOK_SECRET_MISSING",
      "Paddle webhook signing secret is not configured.",
    );
  }

  const headerValue = getHeaderValue(headers, "paddle-signature");
  if (!headerValue) {
    throw new UsageMeteringError(
      401,
      "INVALID_WEBHOOK_SIGNATURE",
      "Missing paddle-signature header.",
    );
  }

  let ts: string | null = null;
  const h1Signatures: string[] = [];

  const parts = headerValue.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key === "ts" && val.length > 0) {
      ts = val;
    } else if (key === "h1" && val.length > 0) {
      h1Signatures.push(val);
    }
  }

  if (!ts || !/^\d+$/.test(ts) || h1Signatures.length === 0) {
    throw new UsageMeteringError(
      401,
      "INVALID_WEBHOOK_SIGNATURE",
      "Malformed paddle-signature header; expected ts=<timestamp>;h1=<hex>.",
    );
  }

  const maxAge = options?.maxAgeSeconds ?? DEFAULT_PADDLE_MAX_AGE_SECONDS;
  if (maxAge > 0) {
    const nowSec = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
    const tsSec = Number.parseInt(ts, 10);
    if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > maxAge) {
      throw new UsageMeteringError(
        401,
        "INVALID_WEBHOOK_SIGNATURE",
        "Paddle webhook signature timestamp is outside the allowed tolerance window.",
      );
    }
  }

  const signedPayload = `${ts}:${rawBody}`;
  const expected = computeHmacSha256Hex(secret, signedPayload);
  let matched = false;
  for (const candidate of h1Signatures) {
    if (timingSafeHexEqual(expected, candidate)) {
      matched = true;
      break;
    }
  }

  if (!matched) {
    throw new UsageMeteringError(
      401,
      "INVALID_WEBHOOK_SIGNATURE",
      "Invalid Paddle webhook signature.",
    );
  }
}

export function verifyWebhookSignature(
  provider: BillingProvider,
  rawBody: string,
  headers: HeaderBag,
  secret: string,
  options?: { nowSeconds?: number; maxAgeSeconds?: number },
): void {
  switch (provider) {
    case "RAZORPAY":
      verifyRazorpaySignature(rawBody, headers, secret);
      return;
    case "LEMON_SQUEEZY":
      verifyLemonSqueezySignature(rawBody, headers, secret);
      return;
    case "PADDLE":
      verifyPaddleSignature(rawBody, headers, secret, options);
      return;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function readString(
  obj: Record<string, unknown> | null,
  key: string,
): string | null {
  if (!obj) {
    return null;
  }
  const value = obj[key];
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function resolveTierFromEvent(
  eventType: string,
  explicitTier: string | null,
): PlanTier | null {
  const lowerEvent = eventType.toLowerCase();
  if (
    lowerEvent.includes("cancel") ||
    lowerEvent.includes("expired") ||
    lowerEvent.includes("halted") ||
    lowerEvent.includes("revoked")
  ) {
    return "FREE";
  }

  if (explicitTier) {
    const upper = explicitTier.trim().toUpperCase();
    if (isPlanTier(upper)) {
      return upper;
    }
    if (upper.includes("AGENCY")) {
      return "AGENCY";
    }
    if (upper.includes("PRO")) {
      return "PRO";
    }
    if (upper.includes("FREE")) {
      return "FREE";
    }
  }

  return null;
}

export function parseProviderWebhookPayload(
  provider: BillingProvider,
  rawBody: string,
): ParsedWebhookEvent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    throw new UsageMeteringError(
      400,
      "INVALID_WEBHOOK_PAYLOAD",
      "Webhook payload must be valid JSON.",
    );
  }

  const root = asRecord(parsed);
  if (!root) {
    throw new UsageMeteringError(
      400,
      "INVALID_WEBHOOK_PAYLOAD",
      "Webhook payload root must be a JSON object.",
    );
  }

  if (provider === "RAZORPAY") {
    const payload = asRecord(root.payload);
    const subscriptionWrap = asRecord(payload?.subscription);
    const subEntity = asRecord(subscriptionWrap?.entity);
    const notes = asRecord(subEntity?.notes);

    const externalEventId =
      readString(root, "event_id") ??
      readString(root, "id") ??
      readString(subEntity, "id");
    const eventType = readString(root, "event") ?? "subscription.updated";
    const teamId = readString(notes, "teamId") ?? readString(root, "teamId");
    const tierRaw =
      readString(notes, "planTier") ??
      readString(subEntity, "plan_id") ??
      readString(root, "planTier");
    const externalSubId = readString(subEntity, "id");

    if (!externalEventId || !teamId) {
      throw new UsageMeteringError(
        400,
        "INVALID_WEBHOOK_PAYLOAD",
        "Razorpay webhook payload missing required event_id or teamId.",
      );
    }

    return {
      provider,
      externalEventId,
      teamId,
      eventType,
      planTierApplied: resolveTierFromEvent(eventType, tierRaw),
      externalSubId,
    };
  }

  if (provider === "LEMON_SQUEEZY") {
    const meta = asRecord(root.meta);
    const customData = asRecord(meta?.custom_data);
    const data = asRecord(root.data);
    const attributes = asRecord(data?.attributes);

    const externalEventId =
      readString(meta, "webhook_id") ??
      readString(root, "id") ??
      readString(data, "id");
    const eventType = readString(meta, "event_name") ?? "subscription_updated";
    const teamId =
      readString(customData, "teamId") ??
      readString(customData, "team_id") ??
      readString(root, "teamId");
    const tierRaw =
      readString(customData, "planTier") ??
      readString(customData, "plan_tier") ??
      readString(attributes, "variant_name") ??
      readString(root, "planTier");
    const externalSubId = readString(data, "id");

    if (!externalEventId || !teamId) {
      throw new UsageMeteringError(
        400,
        "INVALID_WEBHOOK_PAYLOAD",
        "Lemon Squeezy webhook payload missing required webhook_id or teamId.",
      );
    }

    return {
      provider,
      externalEventId,
      teamId,
      eventType,
      planTierApplied: resolveTierFromEvent(eventType, tierRaw),
      externalSubId,
    };
  }

  // PADDLE
  const data = asRecord(root.data);
  const customData = asRecord(data?.custom_data);
  const externalEventId =
    readString(root, "event_id") ??
    readString(root, "notification_id") ??
    readString(root, "id");
  const eventType = readString(root, "event_type") ?? "subscription.updated";
  const teamId =
    readString(customData, "teamId") ??
    readString(customData, "team_id") ??
    readString(root, "teamId");
  const tierRaw =
    readString(customData, "planTier") ??
    readString(customData, "plan_tier") ??
    readString(root, "planTier");
  const externalSubId = readString(data, "id");

  if (!externalEventId || !teamId) {
    throw new UsageMeteringError(
      400,
      "INVALID_WEBHOOK_PAYLOAD",
      "Paddle webhook payload missing required event_id or teamId.",
    );
  }

  return {
    provider,
    externalEventId,
    teamId,
    eventType,
    planTierApplied: resolveTierFromEvent(eventType, tierRaw),
    externalSubId,
  };
}
