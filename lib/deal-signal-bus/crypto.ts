import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";
import { DealSignalBusError, type SignedWebhookEnvelope } from "./types";

export const DEAL_SIGNAL_SECRET_ENV_VARS = [
  "DEAL_SIGNAL_BUS_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export function resolveDealSignalSigningSecret(): string {
  return resolveSigningSecret(DEAL_SIGNAL_SECRET_ENV_VARS);
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function hmacSha256Hex(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

export function canonicalizeJson(value: unknown): string {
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

export function buildSigningMessage(
  timestamp: string,
  payload: Record<string, unknown>,
): string {
  return `${timestamp}.${canonicalizeJson(payload)}`;
}

export function signWebhookPayload(params: {
  targetUrl: string;
  workflowBusTarget: string;
  payload: Record<string, unknown>;
  secret?: string;
  timestamp?: string;
  id?: string;
}): SignedWebhookEnvelope {
  const secret = params.secret ?? resolveDealSignalSigningSecret();
  const timestamp = params.timestamp ?? new Date().toISOString();
  const id = params.id ?? randomUUID();
  const signingMessage = buildSigningMessage(timestamp, params.payload);
  const signatureHex = hmacSha256Hex(signingMessage, secret);
  return {
    id,
    timestamp,
    targetUrl: params.targetUrl,
    workflowBusTarget: params.workflowBusTarget,
    payload: params.payload,
    signatureHex,
    signatureHeader: `t=${timestamp},v1=${signatureHex}`,
  };
}

export function verifyWebhookSignature(params: {
  timestamp: string;
  payload: Record<string, unknown>;
  signatureHex: string;
  secret?: string;
}): boolean {
  if (!params.timestamp || !params.signatureHex) {
    return false;
  }
  const secret = params.secret ?? resolveDealSignalSigningSecret();
  const signingMessage = buildSigningMessage(params.timestamp, params.payload);
  const expectedHex = hmacSha256Hex(signingMessage, secret);
  const a = Buffer.from(expectedHex, "utf8");
  const b = Buffer.from(params.signatureHex.trim().toLowerCase(), "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export function computeUsageEventHash(params: {
  teamId: string;
  subscriptionId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  metadataJson: Record<string, unknown>;
}): string {
  return sha256Hex(
    canonicalizeJson({
      teamId: params.teamId,
      subscriptionId: params.subscriptionId,
      actorId: params.actorId,
      eventType: params.eventType,
      units: params.units,
      idempotencyKey: params.idempotencyKey,
      metadataJson: params.metadataJson,
    }),
  );
}

export function generateId(): string {
  return randomUUID();
}

function isPrivateOrLoopbackHost(rawHost: string): boolean {
  const host = rawHost
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "localhost.localdomain" ||
    host === "ip6-localhost" ||
    host === "ip6-loopback" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  // IPv4 private/link-local/loopback ranges
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((n) => Number(n));
    if (octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) {
      return true;
    }
    const [a, b] = octets;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  // IPv6 ULA/link-local/mapped IPv4 loopback
  if (
    host.startsWith("fe80:") ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("::ffff:127.") ||
    host.startsWith("::ffff:10.") ||
    host.startsWith("::ffff:192.168.") ||
    host.startsWith("::ffff:169.254.")
  ) {
    return true;
  }

  return false;
}

export function validateWebhookTargetUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new DealSignalBusError(
      400,
      "INVALID_TARGET_URL",
      "Target webhook URL must be a valid absolute URL.",
    );
  }

  if (parsed.protocol !== "https:") {
    throw new DealSignalBusError(
      400,
      "SSRF_NON_HTTPS_REJECTED",
      "Only HTTPS webhook target URLs are permitted.",
    );
  }

  if (parsed.username || parsed.password) {
    throw new DealSignalBusError(
      400,
      "SSRF_CREDENTIALS_REJECTED",
      "Embedded credentials in webhook target URLs are not permitted.",
    );
  }

  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new DealSignalBusError(
      400,
      "SSRF_PRIVATE_HOST_REJECTED",
      "Webhook target URLs resolving to localhost or private networks are forbidden.",
    );
  }

  return parsed.toString();
}

export function computeRetryBackoffMs(retryCount: number): number {
  const safeCount = Math.max(1, retryCount);
  return Math.min(60_000, 1_000 * 2 ** (safeCount - 1));
}
