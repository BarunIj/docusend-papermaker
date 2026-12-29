import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import type { MatchedBbox, VdrSearchStatus } from "./types";

export const SIGNING_SECRET_ENV_VARS = [
  "VDR_SEMANTIC_SEARCH_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export interface AuditChecksumPayload {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  queryText: string;
  matchedBbox: MatchedBbox;
  searchLatencyMs: number;
  status: VdrSearchStatus;
  version: number;
  createdByUserId: string;
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = stableSortValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalizeAuditPayload(
  payload: AuditChecksumPayload,
): string {
  return JSON.stringify(stableSortValue(payload));
}

export function resolveVdrSearchSigningSecret(): string {
  return resolveSigningSecret([...SIGNING_SECRET_ENV_VARS]);
}

export function computeVdrSearchAuditChecksum(
  payload: AuditChecksumPayload,
  secret?: string,
): string {
  const signingSecret = secret ?? resolveVdrSearchSigningSecret();
  return computeHmacSha256Hex(canonicalizeAuditPayload(payload), signingSecret);
}

export function verifyVdrSearchAuditChecksum(
  payload: AuditChecksumPayload,
  expectedChecksum: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? resolveVdrSearchSigningSecret();
  return verifyHmacSha256Hex(
    canonicalizeAuditPayload(payload),
    expectedChecksum,
    signingSecret,
  );
}
