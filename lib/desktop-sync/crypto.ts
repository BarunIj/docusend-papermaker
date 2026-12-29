import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import type { DesktopDeltaOperation, DesktopSyncStatus } from "./types";

export const DESKTOP_SYNC_SECRET_ENV_VARS = [
  "DOCUSEND_DESKTOP_SYNC_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export function resolveDesktopSyncSigningSecret(
  envVarNames: string[] = [...DESKTOP_SYNC_SECRET_ENV_VARS],
): string {
  return resolveSigningSecret(envVarNames);
}

export function canonicalizeDesktopSyncPayload(input: {
  teamId: string;
  idempotencyKey: string;
  deviceId: string;
  lastSeq: number;
  pendingOps: DesktopDeltaOperation[];
  airGappedMode: boolean;
  status: DesktopSyncStatus;
  version: number;
  payloadJson: Record<string, unknown>;
}): string {
  const sortedOps = [...input.pendingOps]
    .sort((a, b) => a.seq - b.seq || a.opId.localeCompare(b.opId))
    .map((op) => ({
      opId: op.opId,
      seq: op.seq,
      type: op.type,
      entityId: op.entityId,
      encryptedBlobRef: op.encryptedBlobRef ?? null,
      checksum: op.checksum ?? null,
      clientTimestamp: op.clientTimestamp ?? null,
    }));

  const sortedPayloadKeys = Object.keys(input.payloadJson).sort();
  const normalizedPayload: Record<string, unknown> = {};
  for (const key of sortedPayloadKeys) {
    normalizedPayload[key] = input.payloadJson[key];
  }

  return JSON.stringify({
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    deviceId: input.deviceId,
    lastSeq: input.lastSeq,
    pendingOps: sortedOps,
    airGappedMode: input.airGappedMode,
    status: input.status,
    version: input.version,
    payloadJson: normalizedPayload,
  });
}

export function computeDesktopSyncChecksum(
  canonicalPayload: string,
  secret?: string,
): string {
  const resolvedSecret = secret ?? resolveDesktopSyncSigningSecret();
  return computeHmacSha256Hex(canonicalPayload, resolvedSecret);
}

export function verifyDesktopSyncChecksum(
  canonicalPayload: string,
  expectedChecksumHex: string,
  secret?: string,
): boolean {
  const resolvedSecret = secret ?? resolveDesktopSyncSigningSecret();
  return verifyHmacSha256Hex(
    canonicalPayload,
    expectedChecksumHex,
    resolvedSecret,
  );
}
