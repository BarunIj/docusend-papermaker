import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

import type {
  DualCustodyApprovalEntry,
  DualCustodyReleaseStatus,
} from "./types";

export const DUAL_CUSTODY_SIGNING_SECRET_ENV_VARS = [
  "DOCUSEND_SIGNING_SECRET",
  "SIGNET_HMAC_SECRET",
  "NEXTAUTH_SECRET",
];

export interface ChecksumPayload {
  teamId: string;
  idempotencyKey: string;
  folderId: string;
  requiredQuorum: number;
  approvalsJson: DualCustodyApprovalEntry[];
  status: DualCustodyReleaseStatus;
  version: number;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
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

export function getDualCustodySigningSecret(secretOverride?: string): string {
  if (secretOverride !== undefined) {
    const trimmed = secretOverride.trim();
    if (trimmed.length >= 16) {
      return trimmed;
    }
    throw new Error(
      "Provided signing secret must be at least 16 characters long.",
    );
  }
  return resolveSigningSecret(DUAL_CUSTODY_SIGNING_SECRET_ENV_VARS);
}

export function computeDualCustodyAuditChecksum(
  payload: ChecksumPayload,
  secretOverride?: string,
): string {
  const secret = getDualCustodySigningSecret(secretOverride);
  const canonical = stableStringify({
    teamId: payload.teamId,
    idempotencyKey: payload.idempotencyKey,
    folderId: payload.folderId,
    requiredQuorum: payload.requiredQuorum,
    approvalsJson: payload.approvalsJson,
    status: payload.status,
    version: payload.version,
    payloadJson: payload.payloadJson,
    createdByUserId: payload.createdByUserId,
  });
  return computeHmacSha256Hex(canonical, secret);
}

export function verifyDualCustodyAuditChecksum(
  payload: ChecksumPayload,
  expectedChecksum: string,
  secretOverride?: string,
): boolean {
  const secret = getDualCustodySigningSecret(secretOverride);
  const canonical = stableStringify({
    teamId: payload.teamId,
    idempotencyKey: payload.idempotencyKey,
    folderId: payload.folderId,
    requiredQuorum: payload.requiredQuorum,
    approvalsJson: payload.approvalsJson,
    status: payload.status,
    version: payload.version,
    payloadJson: payload.payloadJson,
    createdByUserId: payload.createdByUserId,
  });
  return verifyHmacSha256Hex(canonical, expectedChecksum, secret);
}
