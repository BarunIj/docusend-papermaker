import { createHmac, timingSafeEqual } from "node:crypto";

import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";

export const CLOUDEVENTS_SIGNING_SECRET_ENV_VARS = [
  "DOCUSEND_CLOUDEVENTS_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export interface OutboxChecksumFields {
  teamId: string;
  idempotencyKey: string;
  eventType: string;
  source: string;
  subject: string;
  payloadJson: Record<string, unknown>;
}

export function resolveCloudEventsSigningSecret(): string {
  return resolveSigningSecret(CLOUDEVENTS_SIGNING_SECRET_ENV_VARS);
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = stableSortValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalizeOutboxFields(fields: OutboxChecksumFields): string {
  return JSON.stringify(
    stableSortValue({
      teamId: fields.teamId,
      idempotencyKey: fields.idempotencyKey,
      eventType: fields.eventType,
      source: fields.source,
      subject: fields.subject,
      payloadJson: fields.payloadJson,
    }),
  );
}

export function computeOutboxAuditChecksum(
  fields: OutboxChecksumFields,
  explicitSecret?: string,
): string {
  const secret = explicitSecret ?? resolveCloudEventsSigningSecret();
  const canonical = canonicalizeOutboxFields(fields);
  return createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

export function verifyOutboxAuditChecksum(
  fields: OutboxChecksumFields,
  expectedHex: string,
  explicitSecret?: string,
): boolean {
  const actualHex = computeOutboxAuditChecksum(fields, explicitSecret);
  const actualBuf = Buffer.from(actualHex, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}
