import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  EnvConfigError,
  LP_BATCH_ROOMS_SECRET_ENV_KEYS,
  type LpAllocationInput,
  type LpBatchRoomUsageEventType,
} from "./types";

export function resolveSigningSecret(
  envKeys: readonly string[] = LP_BATCH_ROOMS_SECRET_ENV_KEYS,
  env: NodeJS.ProcessEnv = process.env,
): string {
  for (const key of envKeys) {
    const raw = env[key];
    if (typeof raw === "string" && raw.trim().length > 0) {
      return raw.trim();
    }
  }
  throw new EnvConfigError(
    `Missing required signing secret. Set one of: ${envKeys.join(", ")}.`,
    envKeys,
  );
}

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

export function hmacSha256Hex(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (normA.length === 0 || normA.length !== normB.length) {
    return false;
  }
  const bufA = Buffer.from(normA, "utf8");
  const bufB = Buffer.from(normB, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function generateId(prefix = "lpb"): string {
  return `${prefix}_${randomUUID().replace(/-/g, "")}`;
}

/**
 * Deterministic SHA-256 manifest checksum across canonicalized LP allocations.
 * Sorting by lpId then normalized lpEmail ensures dry-run verification matches
 * regardless of row ordering.
 */
export function computeManifestChecksum(
  allocations: readonly LpAllocationInput[],
): string {
  const canonicalRows = allocations
    .map((a) => [
      a.lpId.trim(),
      a.lpEmail.trim().toLowerCase(),
      a.attachmentFileName.trim(),
      a.attachmentSha256.trim().toLowerCase(),
      (a.k1FormRef ?? "").trim(),
    ])
    .sort((left, right) => {
      const idCmp = left[0].localeCompare(right[0]);
      if (idCmp !== 0) return idCmp;
      return left[1].localeCompare(right[1]);
    })
    .map((row) => row.join("|"));

  return sha256Hex(canonicalRows.join("\n"));
}

export function buildWatermarkText(
  lpName: string,
  lpEmail: string,
  quarterLabel: string,
  secret: string,
): string {
  const fingerprint = hmacSha256Hex(
    `${lpEmail.trim().toLowerCase()}|${quarterLabel.trim()}`,
    secret,
  ).slice(0, 12);
  return `CONFIDENTIAL - ${lpName.trim()} (${lpEmail.trim().toLowerCase()}) - ${quarterLabel.trim()} - WMK:${fingerprint}`;
}

export function computeUsageEventHash(params: {
  teamId: string;
  runId: string | null;
  actorId: string;
  eventType: LpBatchRoomUsageEventType;
  units: number;
  idempotencyKey: string;
  metadataJson: Record<string, unknown>;
  secret: string;
}): string {
  const canonicalPayload = JSON.stringify({
    teamId: params.teamId,
    runId: params.runId,
    actorId: params.actorId,
    eventType: params.eventType,
    units: params.units,
    idempotencyKey: params.idempotencyKey,
    metadataJson: params.metadataJson,
  });
  return hmacSha256Hex(canonicalPayload, params.secret);
}
