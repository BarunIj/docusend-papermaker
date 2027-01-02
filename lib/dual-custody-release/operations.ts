import { createHash } from "node:crypto";
import { z } from "zod";

import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";
import { clearance, visibleRooms } from "@/lib/multi-tier-vdr/access";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";

import {
  type ChecksumPayload,
  computeDualCustodyAuditChecksum,
  verifyDualCustodyAuditChecksum,
} from "./crypto";
import { approvalEntrySchema } from "./schema";

const secret = () => resolveSigningSecret(["DUAL_CUSTODY_RELEASE_SECRET"]);
const id = z.string().min(1).max(128);
const target = z.object({ folderId: id, groupId: id }).strict();
const decision = z
  .object({
    id,
    version: z.number().int().positive(),
    decision: z.enum(["APPROVE", "REJECT"]),
  })
  .strict();
const details = z
  .object({
    groupId: id,
    folder: z.string(),
    group: z.string(),
    digest: z.string(),
    documents: z.array(z.string()),
    expires: z.string(),
  })
  .strict();

async function inspect(
  { tx, teamId, role }: Workspace,
  folderId: string,
  groupId: string,
) {
  // A new child or new document must never inherit this grant. Restrict the
  // initial release surface to an explicitly reviewed root and its direct files.
  await tx.$queryRaw`SELECT f.id FROM "DataroomFolder" f JOIN "Dataroom" r ON r.id=f."dataroomId" JOIN "ViewerGroup" g ON g."dataroomId"=r.id WHERE f.id=${folderId} AND g.id=${groupId} AND g."teamId"=${teamId} AND r."teamId"=${teamId} FOR UPDATE OF f,g,r`;
  const folder = await tx.dataroomFolder.findFirst({
    where: {
      id: folderId,
      parentId: null,
      dataroom: { teamId, isFrozen: false, ...visibleRooms(role, true) },
      childFolders: { none: {} },
    },
    select: { name: true, updatedAt: true, dataroomId: true },
  });
  if (!folder) throw new OperationError(404, "UNAVAILABLE_FOLDER");
  const group = await tx.viewerGroup.findFirst({
    where: {
      id: groupId,
      teamId,
      dataroomId: folder.dataroomId,
      allowAll: false,
    },
    select: { name: true, updatedAt: true },
  });
  if (!group) throw new OperationError(404, "UNAVAILABLE_GROUP");
  const docs = await tx.$queryRaw<
    { item: string; version: string; name: string; changed: Date }[]
  >`
 SELECT dd.id AS item,v.id AS version,d.name,v."updatedAt" AS changed,d."updatedAt" AS modified,v.file AS storage_key,d.file AS origin FROM "DataroomDocument" dd
 JOIN "Document" d ON d.id=dd."documentId" JOIN "DocumentVersion" v ON v."documentId"=d.id
 WHERE dd."folderId"=${folderId} AND dd."dataroomId"=${folder.dataroomId} AND d."teamId"=${teamId} AND v."isPrimary"
 ORDER BY dd.id LIMIT 51 FOR UPDATE OF d FOR SHARE OF dd,v`;
  const count = await tx.dataroomDocument.count({ where: { folderId } });
  if (
    !count ||
    count > 50 ||
    count !== docs.length ||
    new Set(docs.map((d) => d.item)).size !== count
  )
    throw new OperationError(409, "CHECK_PRIMARY_VERSIONS");
  const items = [folderId, ...docs.map((d) => d.item)];
  if (
    await tx.viewerGroupAccessControls.count({
      where: {
        groupId,
        itemId: { in: items },
        OR: [{ canView: true }, { canDownload: true }],
      },
    })
  )
    throw new OperationError(409, "ALREADY_VISIBLE");
  const digest = createHash("sha256")
    .update(JSON.stringify([folder, group, docs]))
    .digest("hex");
  return {
    digest,
    items,
    group: group.name,
    folder: folder.name,
    documents: docs.map((d) => d.name),
  };
}
export async function read({ tx, teamId, role }: Workspace, query: Input) {
  z.object({}).strict().parse(query);
  const dataroom = { teamId, isFrozen: false, ...visibleRooms(role) };
  const folders = await tx.dataroomFolder.findMany({
    where: {
      parentId: null,
      dataroom,
      childFolders: { none: {} },
      documents: { some: {} },
    },
    select: { id: true, name: true, dataroomId: true },
    orderBy: { id: "asc" },
    take: 100,
  });
  const groups = await tx.viewerGroup.findMany({
    where: { teamId, allowAll: false, dataroom },
    select: { id: true, name: true, dataroomId: true },
    take: 100,
    orderBy: { id: "asc" },
  });
  const recent = await tx.dualCustodyRelease.findMany({
    where: { teamId, payloadJson: { path: ["digest"], not: "" } },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  // History can refer to folders that no longer qualify for a new request.
  // Resolve their current clearance before projecting names or approvers.
  const readable = await tx.dataroomFolder.findMany({
    where: { id: { in: recent.map((r) => r.folderId) }, dataroom },
    select: { id: true },
  });
  const ids = new Set(readable.map((r) => r.id));
  const requests = recent.filter((r) => ids.has(r.folderId));
  const active = await tx.viewerGroupAccessControls.groupBy({
    by: ["dualReleaseId"],
    where: { dualReleaseId: { in: requests.map((r) => r.id) }, canView: true },
    _count: true,
  });
  return {
    folders,
    groups,
    requests: requests.map((r) => {
      const value = details.parse(r.payloadJson);
      const granted = active.find((a) => a.dualReleaseId === r.id)?._count;
      const status =
        r.status === "RELEASED" && granted !== 1 + value.documents.length
          ? "WITHDRAWN"
          : r.status === "PENDING" && Date.parse(value.expires) <= Date.now()
            ? "EXPIRED"
            : r.status;
      return {
        id: r.id,
        status,
        version: r.version,
        owner: r.createdByUserId,
        details: value,
        approvers: z
          .array(approvalEntrySchema)
          .parse(r.approvalsJson)
          .map((a) => a.approverUserId),
      };
    }),
  };
}
export async function write(ctx: Mutation, input: Input) {
  const { tx, teamId, userId, method } = ctx;
  if (method === "POST") {
    const { folderId, groupId } = target.parse(input);
    const { digest, documents, folder, group } = await inspect(
      ctx,
      folderId,
      groupId,
    );
    const payloadJson = {
      digest,
      groupId,
      folder,
      group,
      documents,
      expires: new Date(Date.now() + 86400000).toISOString(),
    };
    const record = {
      folderId,
      teamId,
      idempotencyKey: ctx.key,
      createdByUserId: userId,
      version: 1,
      approvalsJson: [],
      status: "PENDING" as const,
      requiredQuorum: 2,
      payloadJson,
    };
    const row = await tx.dualCustodyRelease.create({
      data: {
        ...record,
        auditChecksum: computeDualCustodyAuditChecksum(record, secret()),
      },
    });
    return { target: row.id, revision: 1 };
  }
  if (method !== "PATCH") throw new OperationError(405, "USE_SIGNED_DECISION");
  const command = decision.parse(input);
  const row = await tx.dualCustodyRelease.findFirst({
    where: {
      id: command.id,
      teamId,
      version: command.version,
      status: "PENDING",
    },
  });
  if (!row) throw new OperationError(409, "STALE_REQUEST");
  // Also guard rejection. Lock the parent before reading the policy so a
  // change in clearance cannot race this decision or the final grant.
  await tx.$queryRaw`SELECT r.id FROM "Dataroom" r JOIN "DataroomFolder" f ON f."dataroomId"=r.id WHERE r."teamId"=${teamId} AND f.id=${row.folderId} FOR UPDATE OF f,r`;
  const allowed = await tx.dataroomFolder.findFirst({
    where: {
      id: row.folderId,
      dataroom: { teamId, isFrozen: false, ...visibleRooms(ctx.role, true) },
    },
    select: {
      dataroom: { select: { tierPolicy: { select: { tierLevel: true } } } },
    },
  });
  if (!allowed) throw new OperationError(404, "UNAVAILABLE_FOLDER");
  const level = allowed.dataroom.tierPolicy?.tierLevel;
  const prior = z.array(approvalEntrySchema).parse(row.approvalsJson);
  const payloadJson = details.parse(row.payloadJson);
  const checked: ChecksumPayload = {
    ...row,
    payloadJson,
    approvalsJson: prior,
    status: "PENDING",
  };
  if (!verifyDualCustodyAuditChecksum(checked, row.auditChecksum, secret()))
    throw new OperationError(409, "INVALID_SIGNATURE");
  if (
    row.createdByUserId === userId ||
    prior.some((a) => a.approverUserId === userId)
  )
    throw new OperationError(403, "DISTINCT_APPROVER_REQUIRED");
  if (Date.parse(payloadJson.expires) <= Date.now())
    throw new OperationError(409, "APPROVAL_EXPIRED");
  const approval = {
    approverUserId: userId,
    decision: command.decision,
    decidedAt: new Date().toISOString(),
  };
  const approvalsJson = [...prior, approval];
  const version = row.version + 1;
  const status =
    command.decision === "REJECT"
      ? "REJECTED"
      : approvalsJson.length === 2
        ? "RELEASED"
        : "PENDING";
  if (command.decision === "APPROVE") {
    const actors = [
      row.createdByUserId,
      ...approvalsJson.map((a) => a.approverUserId),
    ];
    const active = await tx.$queryRaw<
      { id: string; role: string }[]
    >`SELECT "userId" AS id,role FROM "UserTeam" WHERE "teamId"=${teamId} AND "userId"=ANY(${actors}::text[]) AND role IN ('ADMIN','MANAGER') AND status='ACTIVE' AND "blockedAt" IS NULL FOR SHARE`;
    if (
      active.length !== actors.length ||
      (level && active.some((a) => !clearance(a.role).includes(level)))
    )
      throw new OperationError(403, "APPROVER_REVOKED");
    const snapshot = await inspect(ctx, row.folderId, payloadJson.groupId);
    if (snapshot.digest !== payloadJson.digest)
      throw new OperationError(409, "REVIEW_CHANGED");
    if (status === "RELEASED") {
      for (const [index, itemId] of snapshot.items.entries()) {
        const groupId = payloadJson.groupId;
        const grant = {
          dualReleaseId: row.id,
          canView: true,
          canDownload: false,
        };
        await tx.viewerGroupAccessControls.upsert({
          where: { groupId_itemId: { groupId, itemId } },
          create: {
            ...grant,
            groupId,
            itemId,
            itemType: index === 0 ? "DATAROOM_FOLDER" : "DATAROOM_DOCUMENT",
          },
          update: grant,
        });
      }
    }
  }
  const auditChecksum = computeDualCustodyAuditChecksum(
    { ...checked, approvalsJson, status, version },
    secret(),
  );
  await tx.dualCustodyRelease.update({
    where: { id: row.id, teamId, version: row.version },
    data: {
      version,
      status,
      auditChecksum,
      approvalsJson: approvalsJson.map((a) => ({ ...a })),
    },
  });
  return { target: row.id, revision: version };
}
