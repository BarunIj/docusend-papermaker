import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import type { AssetKind, PreviewStatus } from "./types";

export const PREVIEW_SIGNING_SECRET_ENV_VARS = [
  "SANDBOXED_PREVIEWER_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export function getPreviewSigningSecret(): string {
  return resolveSigningSecret(PREVIEW_SIGNING_SECRET_ENV_VARS);
}

export interface PreviewChecksumInput {
  teamId: string;
  idempotencyKey: string;
  assetId: string;
  assetKind: AssetKind;
  sizeBytes: number;
  estimatedLoadMs: number;
  readOnlyWatermark: boolean;
  status: PreviewStatus;
  version: number;
}

export function canonicalizePreviewPayload(
  input: PreviewChecksumInput,
): string {
  return JSON.stringify({
    teamId: input.teamId,
    idempotencyKey: input.idempotencyKey,
    assetId: input.assetId,
    assetKind: input.assetKind,
    sizeBytes: input.sizeBytes,
    estimatedLoadMs: input.estimatedLoadMs,
    readOnlyWatermark: input.readOnlyWatermark,
    status: input.status,
    version: input.version,
  });
}

export function computePreviewAuditChecksum(
  input: PreviewChecksumInput,
  secret?: string,
): string {
  const signingSecret = secret ?? getPreviewSigningSecret();
  return computeHmacSha256Hex(canonicalizePreviewPayload(input), signingSecret);
}

export function verifyPreviewAuditChecksum(
  input: PreviewChecksumInput,
  expectedHex: string,
  secret?: string,
): boolean {
  const signingSecret = secret ?? getPreviewSigningSecret();
  return verifyHmacSha256Hex(
    canonicalizePreviewPayload(input),
    expectedHex,
    signingSecret,
  );
}
