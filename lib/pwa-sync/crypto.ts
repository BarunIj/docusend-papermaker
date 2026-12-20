import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import type { PwaSyncStatus } from "./types";

export const PWA_SYNC_SIGNING_SECRET_ENV_VARS = [
  "PWA_SYNC_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
];

export interface CursorChecksumInput {
  teamId: string;
  idempotencyKey: string;
  deviceId: string;
  cursorToken: string;
  pendingMutations: number;
  pushSubscribed: boolean;
  lighthouseScore: number;
  status: PwaSyncStatus;
  version: number;
  payloadJson: Record<string, unknown>;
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
    .map(([key, val]) => `${JSON.stringify(key)}:${stableStringify(val)}`)
    .join(",")}}`;
}

export function resolvePwaSyncSigningSecret(): string {
  return resolveSigningSecret(PWA_SYNC_SIGNING_SECRET_ENV_VARS);
}

export function canonicalizeCursorPayload(input: CursorChecksumInput): string {
  return stableStringify({
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    deviceId: input.deviceId,
    cursorToken: input.cursorToken,
    pendingMutations: input.pendingMutations,
    pushSubscribed: input.pushSubscribed,
    lighthouseScore: input.lighthouseScore,
    status: input.status,
    version: input.version,
    payloadJson: input.payloadJson,
  });
}

export function computeCursorAuditChecksum(
  input: CursorChecksumInput,
  secret?: string,
): string {
  const signingSecret = secret ?? resolvePwaSyncSigningSecret();
  return computeHmacSha256Hex(canonicalizeCursorPayload(input), signingSecret);
}

export function verifyCursorAuditChecksum(
  input: CursorChecksumInput,
  expectedHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? resolvePwaSyncSigningSecret();
  return verifyHmacSha256Hex(
    canonicalizeCursorPayload(input),
    expectedHex,
    signingSecret,
  );
}
