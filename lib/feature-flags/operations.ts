import type { ExperimentAssignment } from "@prisma/client";
import { z } from "zod";

import {
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";

import { FEATURE_FLAGS_EVENT_TYPE } from "./types";

// R16-compatible MurmurHash3 x86/32, seed 0. Allocation only. Integrity
// is verified separately with a server key before any rule is evaluated.
export function bucket(input: string) {
  const bytes = new TextEncoder().encode(input);
  let h = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    let k =
      bytes[i] |
      (bytes[i + 1] << 8) |
      (bytes[i + 2] << 16) |
      (bytes[i + 3] << 24);
    k = Math.imul(k, 0xcc9e2d51);
    h ^= Math.imul((k << 15) | (k >>> 17), 0x1b873593);
    if (i + 4 <= bytes.length)
      h = (Math.imul((h << 13) | (h >>> 19), 5) + 0xe6546b64) | 0;
  }
  h ^= bytes.length;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) % 100;
}
const key = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const config = z
  .object({
    flagKey: key,
    group: key,
    offset: z.number().int().min(0).max(99),
    rolloutPct: z.number().int().min(0).max(100),
    expectedVersion: z.number().int().nonnegative(),
    enabled: z.boolean(),
  })
  .strict();
const query = z.object({ flagKey: key.optional() }).strict();
const secret = () => resolveSigningSecret(["FEATURE_FLAGS_SIGNING_SECRET"]);
type Signed = Pick<
  ExperimentAssignment,
  | "teamId"
  | "flagKey"
  | "variant"
  | "bucketScore"
  | "rolloutPct"
  | "version"
  | "status"
  | "createdByUserId"
  | "idempotencyKey"
>;
function serialized(r: Signed) {
  return JSON.stringify([
    FEATURE_FLAGS_EVENT_TYPE,
    r.teamId,
    r.flagKey,
    r.variant,
    r.bucketScore,
    r.rolloutPct,
    r.version,
    r.status,
    r.createdByUserId,
    r.idempotencyKey,
  ]);
}
export function evaluate(
  r: Signed & { auditChecksum: string },
  user: string,
  signingKey: string,
) {
  if (!verifyHmacSha256Hex(serialized(r), r.auditChecksum, signingKey))
    throw new OperationError(409, "INVALID_RULE_SIGNATURE");
  const score = bucket(JSON.stringify([r.teamId, r.variant, user]));
  return {
    flagKey: r.flagKey,
    group: r.variant,
    offset: r.bucketScore,
    rolloutPct: r.rolloutPct,
    version: r.version,
    enabled: r.status === "ACTIVE",
    treatment:
      r.status === "ACTIVE" &&
      score >= r.bucketScore &&
      score < r.bucketScore + r.rolloutPct,
  };
}

async function current({ tx, teamId }: Workspace) {
  // Each change appends a signed revision. Never serve an earlier cached rule.
  const rows = await tx.$queryRaw<ExperimentAssignment[]>`
 SELECT DISTINCT ON (flag_key) team_id AS "teamId", flag_key AS "flagKey", variant,
 bucket_score AS "bucketScore", rollout_pct AS "rolloutPct", version, status,
 created_by_user_id AS "createdByUserId", idempotency_key AS "idempotencyKey",
 audit_checksum AS "auditChecksum"
 FROM "docusend_papermaker_experiment_assignments_f25"
 WHERE team_id=${teamId} AND subject_key='@rule'
 ORDER BY flag_key, version DESC LIMIT 101`;
  if (rows.length > 100) throw new OperationError(409, "RULE_LIMIT");
  return rows;
}
export async function read(ctx: Workspace, input: Input) {
  const { flagKey } = query.parse(input);
  if (!flagKey && ctx.role !== "ADMIN")
    throw new OperationError(403, "ADMIN_REQUIRED");
  const signingKey = secret();
  const rules = (await current(ctx)).map((r) =>
    evaluate(r, ctx.userId, signingKey),
  );
  if (flagKey)
    return {
      flagKey,
      treatment: rules.find((r) => r.flagKey === flagKey)?.treatment ?? false,
    };
  return { rules };
}
export async function write(ctx: Mutation, input: Input) {
  const { tx, teamId, userId, method } = ctx;
  const value = config.parse(input);
  const { rules } = await read(ctx, {});
  const before = rules?.find((r) => r.flagKey === value.flagKey);
  if (
    (before?.version ?? 0) !== value.expectedVersion ||
    (method === "POST") === Boolean(before)
  )
    throw new OperationError(409, "STALE_RULE");
  if (!before && rules?.length === 100)
    throw new OperationError(409, "RULE_LIMIT");
  const enabled = method !== "DELETE" && value.enabled;
  const end = value.offset + value.rolloutPct;
  if (end > 100) throw new OperationError(400, "INVALID_RANGE");
  if (
    enabled &&
    rules?.some(
      (r) =>
        r.enabled &&
        r.flagKey !== value.flagKey &&
        r.group === value.group &&
        value.offset < r.offset + r.rolloutPct &&
        r.offset < end &&
        r.rolloutPct &&
        value.rolloutPct,
    )
  )
    throw new OperationError(409, "OVERLAPPING_COHORT");
  const data = {
    teamId,
    createdByUserId: userId,
    idempotencyKey: ctx.key,
    subjectKey: "@rule",
    flagKey: value.flagKey,
    variant: value.group,
    rolloutPct: value.rolloutPct,
    bucketScore: value.offset,
    version: value.expectedVersion + 1,
    status: enabled ? "ACTIVE" : "PAUSED",
    payloadJson: { type: FEATURE_FLAGS_EVENT_TYPE },
  };
  const row = await tx.experimentAssignment.create({
    data: {
      ...data,
      auditChecksum: computeHmacSha256Hex(serialized(data), secret()),
    },
  });
  return { target: row.flagKey, revision: row.version };
}
