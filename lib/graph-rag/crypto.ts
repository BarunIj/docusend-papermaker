import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import type { GraphEdge, GraphSyncStatus } from "./types";

export { computeHmacSha256Hex, resolveSigningSecret, verifyHmacSha256Hex };

export const GRAPH_RAG_SIGNING_SECRET_ENV_VARS = [
  "GRAPH_RAG_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export interface GraphEntityChecksumInput {
  teamId: string;
  idempotencyKey: string;
  entityKey: string;
  entityType: string;
  edgesJson: GraphEdge[];
  hopDepth: number;
  queryP95Ms: number;
  status: GraphSyncStatus;
  version: number;
  payloadJson: Record<string, unknown>;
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

export function canonicalizeGraphEntityPayload(
  input: GraphEntityChecksumInput,
): string {
  return JSON.stringify(stableSortValue(input));
}

export function resolveGraphRagSigningSecret(overrideSecret?: string): string {
  if (overrideSecret !== undefined) {
    const trimmed = overrideSecret.trim();
    if (trimmed.length >= 16) {
      return trimmed;
    }
  }
  return resolveSigningSecret(GRAPH_RAG_SIGNING_SECRET_ENV_VARS);
}

export function computeGraphEntityChecksum(
  input: GraphEntityChecksumInput,
  secret?: string,
): string {
  const resolvedSecret = resolveGraphRagSigningSecret(secret);
  const canonical = canonicalizeGraphEntityPayload(input);
  return computeHmacSha256Hex(canonical, resolvedSecret);
}

export function verifyGraphEntityChecksum(
  input: GraphEntityChecksumInput,
  expectedChecksum: string,
  secret?: string,
): boolean {
  const resolvedSecret = resolveGraphRagSigningSecret(secret);
  const canonical = canonicalizeGraphEntityPayload(input);
  return verifyHmacSha256Hex(canonical, expectedChecksum, resolvedSecret);
}
