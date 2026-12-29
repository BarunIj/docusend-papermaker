import { createHash } from "node:crypto";
import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import type { IsolatedGroup } from "./types";

export const CHINESE_WALL_SIGNING_SECRET_ENV_VARS = [
  "CHINESE_WALL_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function stableSerialize(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function resolveChineseWallSigningSecret(): string {
  return resolveSigningSecret(CHINESE_WALL_SIGNING_SECRET_ENV_VARS);
}

/**
 * Derives a deterministic SHA-256 hex digest representing the ordered wall group set
 * for a dataroom under a team. Uses node:crypto SHA-256 (zero FNV-1a/MD5).
 */
export function deriveWallGroupKeyHash(params: {
  teamId: string;
  dataroomId: string;
  isolatedGroups: IsolatedGroup[];
}): string {
  const normalizedGroupIds = params.isolatedGroups
    .map(
      (group) =>
        `${group.stage}:${group.groupId}:${group.isCleanTeam ? "clean" : "bidder"}`,
    )
    .sort();
  const material = `${params.teamId}|${params.dataroomId}|${normalizedGroupIds.join(",")}`;
  return createHash("sha256").update(material, "utf8").digest("hex");
}

export function buildAuditChecksumMaterial(params: {
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  wallGroupKeyHash: string;
  isolatedGroups: IsolatedGroup[];
  cleanTeamOnly: boolean;
  status: string;
  version: number;
  createdByUserId: string;
}): string {
  return stableSerialize({
    teamId: params.teamId,
    idempotencyKey: params.idempotencyKey,
    dataroomId: params.dataroomId,
    wallGroupKeyHash: params.wallGroupKeyHash,
    isolatedGroups: params.isolatedGroups,
    cleanTeamOnly: params.cleanTeamOnly,
    status: params.status,
    version: params.version,
    createdByUserId: params.createdByUserId,
  });
}

export function computeAuditChecksum(
  params: Parameters<typeof buildAuditChecksumMaterial>[0],
  secretOverride?: string,
): string {
  const secret = secretOverride ?? resolveChineseWallSigningSecret();
  return computeHmacSha256Hex(buildAuditChecksumMaterial(params), secret);
}

export function verifyAuditChecksum(
  params: Parameters<typeof buildAuditChecksumMaterial>[0],
  expectedHex: string,
  secretOverride?: string,
): boolean {
  const secret = secretOverride ?? resolveChineseWallSigningSecret();
  return verifyHmacSha256Hex(
    buildAuditChecksumMaterial(params),
    expectedHex,
    secret,
  );
}
