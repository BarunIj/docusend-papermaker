import { createHash } from "node:crypto";
import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";

export const SIGNING_SECRET_ENV_VARS = [
  "FORENSIC_WATERMARK_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

/**
 * Resolves the HMAC signing secret from environment variables.
 * Fails closed via EnvConfigError if no valid secret (>= 16 chars) is configured.
 */
export function resolveWatermarkSigningSecret(): string {
  return resolveSigningSecret(SIGNING_SECRET_ENV_VARS);
}

/**
 * Computes the deterministic SHA-256 forensic hash binding viewer identity,
 * client IP address, and UTC timestamp (`viewerEmail|viewerIp|utcTimestamp`).
 */
export function computeForensicHash(params: {
  viewerEmail: string;
  viewerIp: string;
  utcTimestamp: string;
}): string {
  const normalizedEmail = params.viewerEmail.trim().toLowerCase();
  const normalizedIp = params.viewerIp.trim();
  const normalizedTimestamp = params.utcTimestamp.trim();
  const preimage = `${normalizedEmail}|${normalizedIp}|${normalizedTimestamp}`;
  return createHash("sha256").update(preimage, "utf8").digest("hex");
}

/**
 * Builds canonical audit checksum payload and signs it with HMAC-SHA256.
 */
export function computeAuditChecksum(params: {
  teamId: string;
  documentId: string;
  forensicHash: string;
  luminanceAlpha: number;
  gridDensity: number;
  status: string;
  version: number;
  secret?: string;
}): string {
  const secret = params.secret ?? resolveWatermarkSigningSecret();
  const canonical = [
    params.teamId,
    params.documentId,
    params.forensicHash,
    params.luminanceAlpha.toFixed(4),
    String(params.gridDensity),
    params.status,
    String(params.version),
  ].join("|");
  return computeHmacSha256Hex(canonical, secret);
}

/**
 * Constant-time verification of an HMAC-SHA256 audit checksum.
 */
export function verifyAuditChecksum(params: {
  teamId: string;
  documentId: string;
  forensicHash: string;
  luminanceAlpha: number;
  gridDensity: number;
  status: string;
  version: number;
  expectedChecksum: string;
  secret?: string;
}): boolean {
  const secret = params.secret ?? resolveWatermarkSigningSecret();
  const canonical = [
    params.teamId,
    params.documentId,
    params.forensicHash,
    params.luminanceAlpha.toFixed(4),
    String(params.gridDensity),
    params.status,
    String(params.version),
  ].join("|");
  return verifyHmacSha256Hex(canonical, params.expectedChecksum, secret);
}

export { computeHmacSha256Hex, resolveSigningSecret, verifyHmacSha256Hex };
