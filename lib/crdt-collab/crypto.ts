import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import { FEATURE_ID, type CrdtSnapshotStatus } from "./types";

export const CRDT_COLLAB_SECRET_ENV_VARS = [
  "CRDT_COLLAB_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export interface CrdtChecksumInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  roomId: string;
  stateVectorHex: string;
  activeEditors: number;
  propagationMs: number;
  status: CrdtSnapshotStatus;
  version: number;
  payloadJson: Record<string, unknown>;
}

function stableNormalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(stableNormalize);
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const entry = record[key];
    if (entry !== undefined) {
      sorted[key] = stableNormalize(entry);
    }
  }
  return sorted;
}

export function canonicalizeCrdtChecksumPayload(
  input: CrdtChecksumInput,
): string {
  return JSON.stringify(
    stableNormalize({
      featureId: FEATURE_ID,
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      documentId: input.documentId,
      roomId: input.roomId,
      stateVectorHex: input.stateVectorHex.toLowerCase(),
      activeEditors: input.activeEditors,
      propagationMs: input.propagationMs,
      status: input.status,
      version: input.version,
      payloadJson: input.payloadJson,
    }),
  );
}

export function resolveCrdtSigningSecret(explicitSecret?: string): string {
  const trimmed = explicitSecret?.trim();
  if (trimmed && trimmed.length >= 16) {
    return trimmed;
  }
  return resolveSigningSecret(CRDT_COLLAB_SECRET_ENV_VARS);
}

export function computeCrdtAuditChecksum(
  input: CrdtChecksumInput,
  explicitSecret?: string,
): string {
  const secret = resolveCrdtSigningSecret(explicitSecret);
  const canonical = canonicalizeCrdtChecksumPayload(input);
  return computeHmacSha256Hex(canonical, secret);
}

export function verifyCrdtAuditChecksum(
  input: CrdtChecksumInput,
  expectedChecksumHex: string,
  explicitSecret?: string,
): boolean {
  const secret = resolveCrdtSigningSecret(explicitSecret);
  const canonical = canonicalizeCrdtChecksumPayload(input);
  return verifyHmacSha256Hex(canonical, expectedChecksumHex, secret);
}
