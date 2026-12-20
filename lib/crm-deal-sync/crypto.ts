import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  type CloudEventEnvelope,
  createCloudEvent,
  resolveSigningSecret,
} from "@/lib/api/v2/docusend-env";
import { ALLOWED_PII_FIELDS, type AllowedPiiField } from "./types";

export const CRM_DEAL_SYNC_SECRET_ENV_KEYS = [
  "CRM_DEAL_SYNC_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export function resolveCrmDealSyncSecret(): string {
  return resolveSigningSecret(CRM_DEAL_SYNC_SECRET_ENV_KEYS);
}

export function normalizeCanonicalEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function computeCanonicalEmailHash(email: string): string {
  const normalized = normalizeCanonicalEmail(email);
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

export function maskEmailAddress(email: string): string {
  const normalized = normalizeCanonicalEmail(email);
  const atIndex = normalized.indexOf("@");
  if (atIndex <= 0) {
    return "***";
  }
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  if (!domain) {
    return `${local.slice(0, 1)}***`;
  }
  const visiblePrefix =
    local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visiblePrefix}***@${domain}`;
}

const ALLOWED_PII_SET = new Set<string>(ALLOWED_PII_FIELDS);

export function filterAllowedPiiFields(
  rawFields: Record<string, unknown> | undefined,
): {
  mapped: Record<string, string>;
  redactedKeys: string[];
} {
  const mapped: Record<string, string> = {};
  const redactedKeys: string[] = [];

  if (!rawFields || typeof rawFields !== "object") {
    return { mapped, redactedKeys };
  }

  for (const [key, value] of Object.entries(rawFields).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (!ALLOWED_PII_SET.has(key as AllowedPiiField)) {
      redactedKeys.push(key);
      continue;
    }
    if (value === null || value === undefined) {
      continue;
    }
    const str = String(value).trim();
    if (str.length > 0) {
      mapped[key] = str.slice(0, 256);
    }
  }

  return { mapped, redactedKeys };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

export function computePayloadDigestHex(payload: unknown): string {
  return createHash("sha256")
    .update(stableStringify(payload), "utf8")
    .digest("hex");
}

export function computeEventHashHex(params: {
  teamId: string;
  actorId: string;
  eventType: string;
  idempotencyKey: string;
  syncRecordId: string | null;
  units: number;
  metadataJson: Record<string, unknown>;
}): string {
  return createHash("sha256")
    .update(stableStringify(params), "utf8")
    .digest("hex");
}

export function signWebhookPayloadHex(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

export function verifyWebhookSignatureHex(
  rawPayload: string,
  signatureHeader: string,
  secret: string,
): boolean {
  const cleaned = signatureHeader.trim().replace(/^sha256=/i, "");
  if (!/^[a-f0-9]{64}$/i.test(cleaned)) {
    return false;
  }
  const expectedHex = signWebhookPayloadHex(rawPayload, secret).toLowerCase();
  const providedHex = cleaned.toLowerCase();
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  const providedBuf = Buffer.from(providedHex, "utf8");
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}

export function buildCrmSyncCloudEvent<
  TData extends Record<string, unknown> = Record<string, unknown>,
>(params: {
  type: string;
  teamId: string;
  subject: string;
  data: TData;
}): CloudEventEnvelope<TData> {
  return createCloudEvent({
    type: params.type,
    source: `urn:docusend:crm-deal-sync:${params.teamId}`,
    subject: params.subject,
    data: params.data,
  });
}

export function generateOpaqueId(): string {
  return randomUUID();
}
