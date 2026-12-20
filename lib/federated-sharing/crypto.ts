import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import type { FederationLinkStatus } from "./types";

export const FEDERATED_SHARING_SECRET_ENV_VARS = [
  "DOCUSEND_FEDERATED_SHARING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export interface FederationAuditPayload {
  teamId: string;
  idempotencyKey: string;
  partnerOrgDomain: string;
  negotiatedCaps: string[];
  handshakeLatencyMs: number;
  status: FederationLinkStatus;
  version: number;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stableSortValue(item));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = stableSortValue(record[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalizeAuditPayload(
  payload: FederationAuditPayload,
): string {
  return JSON.stringify(stableSortValue(payload));
}

export function resolveFederationSecret(overrideSecret?: string): string {
  if (overrideSecret !== undefined) {
    const trimmed = overrideSecret.trim();
    if (trimmed.length >= 16) {
      return trimmed;
    }
  }
  return resolveSigningSecret(FEDERATED_SHARING_SECRET_ENV_VARS);
}

export function computeFederationAuditChecksum(
  payload: FederationAuditPayload,
  overrideSecret?: string,
): string {
  const secret = resolveFederationSecret(overrideSecret);
  const canonical = canonicalizeAuditPayload(payload);
  return computeHmacSha256Hex(canonical, secret);
}

export function verifyFederationAuditChecksum(
  payload: FederationAuditPayload,
  expectedHex: string,
  overrideSecret?: string,
): boolean {
  const secret = resolveFederationSecret(overrideSecret);
  const canonical = canonicalizeAuditPayload(payload);
  return verifyHmacSha256Hex(canonical, expectedHex, secret);
}
