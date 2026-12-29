import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import { CLEANROOM_BROWSER_STREAM_SIGNING_ENV_VARS } from "./types";

export interface StreamChecksumInput {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  codec: string;
  frameLatencyMs: number;
  zeroClientCache: boolean;
  status: string;
  version: number;
  createdByUserId: string;
}

export function resolveCleanroomStreamSigningSecret(): string {
  return resolveSigningSecret(CLEANROOM_BROWSER_STREAM_SIGNING_ENV_VARS);
}

export function canonicalizeChecksumPayload(
  input: StreamChecksumInput,
): string {
  return JSON.stringify({
    codec: input.codec,
    createdByUserId: input.createdByUserId,
    dataroomId: input.dataroomId,
    frameLatencyMs: input.frameLatencyMs,
    idempotencyKey: input.idempotencyKey,
    status: input.status,
    teamId: input.teamId,
    version: input.version,
    zeroClientCache: input.zeroClientCache,
  });
}

export function computeStreamAuditChecksum(
  input: StreamChecksumInput,
  secret?: string,
): string {
  const signingSecret = secret ?? resolveCleanroomStreamSigningSecret();
  return computeHmacSha256Hex(
    canonicalizeChecksumPayload(input),
    signingSecret,
  );
}

export function verifyStreamAuditChecksum(
  input: StreamChecksumInput,
  expectedHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? resolveCleanroomStreamSigningSecret();
  return verifyHmacSha256Hex(
    canonicalizeChecksumPayload(input),
    expectedHex,
    signingSecret,
  );
}
