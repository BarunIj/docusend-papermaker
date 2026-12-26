import { z } from "zod";

import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";

import {
  computeAuditChecksum,
  computeEntryHash,
  computeMerkleRoot,
  sha256Hex,
  verifyAuditChecksum,
} from "./crypto";
import { GENESIS_PREVIOUS_HASH } from "./types";

const append = z.object({ viewId: z.string().min(1).max(128) }).strict();
const pin = z
  .object({
    sequence: z.number().int().positive(),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
function signing(epoch: string) {
  if (!/^[A-Z0-9_]{1,32}$/.test(epoch))
    throw new OperationError(503, "UNKNOWN_EPOCH");
  return resolveSigningSecret(["AUDIT_KEY_" + epoch]);
}
async function ledger({ tx, teamId }: Workspace) {
  const rows = await tx.hashChainedAuditEntry.findMany({
    where: { teamId, sequence: { not: null } },
    orderBy: { sequence: "asc" },
    take: 5001,
  });
  if (rows.length > 5000) throw new OperationError(409, "ARCHIVE_REQUIRED");
  let previous = GENESIS_PREVIOUS_HASH;
  for (const [i, row] of rows.entries()) {
    const payloadJson = row.payloadJson as Record<string, unknown>;
    const hash = computeEntryHash({ ...row, payloadJson });
    const root = computeMerkleRoot([previous, hash]);
    if (
      row.sequence !== i + 1 ||
      row.sequence !== payloadJson.sequence ||
      row.previousHash !== previous ||
      row.entryHash !== hash ||
      row.merkleRoot !== root ||
      !verifyAuditChecksum(
        { root, hash, sequence: row.sequence, teamId },
        row.auditChecksum,
        signing(String(payloadJson.epoch)),
      )
    )
      throw new OperationError(409, "AUDIT_MISMATCH");
    previous = hash;
  }
  return rows;
}
export async function read(ctx: Workspace, input: Input) {
  const { checkpoint } = z
    .object({ checkpoint: z.string().max(220).optional() })
    .strict()
    .parse(input);
  const entries = await ledger(ctx);
  if (checkpoint) {
    const [sequence, hash, ...extra] = checkpoint.split(".");
    const previous = pin.parse({ sequence: Number(sequence), hash });
    if (
      extra.length ||
      entries[previous.sequence - 1]?.entryHash !== previous.hash
    )
      throw new OperationError(409, "CHECKPOINT_MISMATCH");
  }
  const views = await ctx.tx.view.findMany({
    where: {
      teamId: ctx.teamId,
      dataroom: { teamId: ctx.teamId },
      link: { teamId: ctx.teamId },
      isArchived: false,
    },
    take: 50,
    orderBy: { viewedAt: "desc" },
    select: { id: true, viewedAt: true, dataroom: { select: { name: true } } },
  });
  const sequence = entries.length;
  return {
    views,
    verified: !!checkpoint,
    checkpoint: sequence
      ? sequence + "." + entries[sequence - 1].entryHash
      : null,
    entries: entries.map(
      ({
        sequence,
        dataroomId,
        createdByUserId,
        payloadJson,
        entryHash,
        previousHash,
        merkleRoot,
        auditChecksum,
      }) => ({
        sequence,
        dataroomId,
        createdByUserId,
        teamId: ctx.teamId,
        payloadJson,
        entryHash,
        previousHash,
        merkleRoot,
        auditChecksum,
      }),
    ),
  };
}

export async function write(ctx: Mutation, input: Input) {
  if (ctx.method !== "POST") throw new OperationError(405, "APPEND_ONLY");
  const { teamId, userId, tx } = ctx;
  const { viewId } = append.parse(input);
  const view = await tx.view.findFirst({
    where: {
      id: viewId,
      teamId,
      dataroom: { teamId },
      link: { teamId },
      isArchived: false,
    },
    select: {
      linkId: true,
      dataroomId: true,
      viewerId: true,
      viewedAt: true,
      verified: true,
      agreementResponse: {
        select: { clickwrapRevision: true, completedAt: true },
      },
    },
  });
  if (!view?.dataroomId) throw new OperationError(404, "VIEW_UNAVAILABLE");
  const rows = await ledger(ctx);
  if (rows.length >= 5000) throw new OperationError(409, "ARCHIVE_REQUIRED");
  const sequence = rows.length + 1;
  const epoch = process.env.AUDIT_CURRENT_KEY ?? "V1";
  const previousHash = rows.at(-1)?.entryHash ?? GENESIS_PREVIOUS_HASH;
  const payloadJson = {
    sequence,
    epoch,
    viewId,
    linkId: view.linkId,
    viewer: view.viewerId ? sha256Hex(teamId + ":" + view.viewerId) : null,
    verified: view.verified,
    viewedAt: view.viewedAt.toISOString(),
    agreementRevision: view.agreementResponse?.clickwrapRevision ?? null,
    acceptedAt: view.agreementResponse?.completedAt?.toISOString() ?? null,
    recordedAt: new Date().toISOString(),
  };
  const record = {
    teamId,
    dataroomId: view.dataroomId,
    createdByUserId: userId,
    previousHash,
    payloadJson,
  };
  const entryHash = computeEntryHash(record);
  const merkleRoot = computeMerkleRoot([previousHash, entryHash]);
  const auditChecksum = computeAuditChecksum(
    { root: merkleRoot, hash: entryHash, sequence, teamId },
    signing(epoch),
  );
  await tx.hashChainedAuditEntry.create({
    data: {
      ...record,
      entryHash,
      merkleRoot,
      sequence,
      auditChecksum,
      idempotencyKey: "view:" + viewId,
    },
  });
  return { target: entryHash, revision: sequence };
}
