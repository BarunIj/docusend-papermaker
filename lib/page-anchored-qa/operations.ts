import { randomUUID } from "node:crypto";
import { z } from "zod";

import { visibleRooms } from "@/lib/multi-tier-vdr/access";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";
import {
  bytes,
  digest,
  pdfPages,
  versionFields,
} from "@/lib/workspace-operations/pdf-source";
import { sealed, verified } from "@/lib/workspace-operations/proof";

const domain = "page-anchored-qa";
const ref = z
  .object({ id: z.string().uuid(), version: z.number().int().positive() })
  .strict();

const key = z.string().min(1).max(128);
const message = z.string().trim().min(2).max(2000);
const draft = z
  .object({
    groupId: key,
    attachmentId: key,
    page: z.number().int().positive().max(32),
    quote: z.string().trim().min(1).max(300),
    question: message,
  })
  .strict();
const change = ref.extend({ groupId: key, message });
async function scope(
  { teamId, tx, role, userId }: Workspace,
  groupId?: string,
) {
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true },
  });
  if (role !== "ADMIN" && (!user?.email || !user.emailVerified)) return [];
  // A manager must also be a verified member of the actual bidder group.
  const groups = await tx.viewerGroup.findMany({
    where: {
      teamId,
      id: groupId,
      ...(role === "ADMIN"
        ? {}
        : {
            members: {
              some: {
                viewer: {
                  teamId,
                  verified: true,
                  email: { equals: user!.email!, mode: "insensitive" },
                },
              },
            },
          }),
      dataroom: { teamId, isFrozen: false, ...visibleRooms(role, true) },
    },
    select: {
      id: true,
      name: true,
      dataroomId: true,
      allowAll: true,
      accessControls: {
        where: { itemType: "DATAROOM_DOCUMENT", canView: true },
        select: { itemId: true },
      },
    },
    orderBy: { id: "asc" },
    take: 100,
  });
  const files = await tx.dataroomDocument.findMany({
    where: {
      dataroomId: { in: groups.map((g) => g.dataroomId) },
      document: { teamId },
    },
    select: {
      id: true,
      dataroomId: true,
      document: {
        select: {
          id: true,
          name: true,
          versions: {
            where: { isPrimary: true },
            take: 2,
            select: versionFields,
          },
        },
      },
    },
    orderBy: { id: "asc" },
    take: 500,
  });
  return groups.flatMap((g) =>
    files.flatMap((f) => {
      const v = f.document.versions[0];
      if (
        g.dataroomId !== f.dataroomId ||
        (!g.allowAll && !g.accessControls.some((c) => c.itemId === f.id)) ||
        f.document.versions.length !== 1 ||
        v.type !== "pdf"
      )
        return [];
      return [
        {
          name: g.name + " / " + f.document.name,
          groupId: g.id,
          roomId: g.dataroomId,
          attachmentId: f.id,
          documentId: f.document.id,
          v,
        },
      ];
    }),
  );
}
type File = Awaited<ReturnType<typeof scope>>[number];
type Question = {
  bidderGroupId: string;
  roomId: string | null;
  documentId: string;
  versionId: string | null;
  payloadJson: unknown;
};
function match(files: File[], r: Question) {
  return files.find(
    (f) =>
      f.attachmentId ===
        (r.payloadJson as { attachmentId: string }).attachmentId &&
      f.documentId === r.documentId &&
      f.groupId === r.bidderGroupId &&
      f.roomId === r.roomId,
  );
}
async function current(teamId: string, file: File, r: Question) {
  return (
    file.v.id === r.versionId &&
    (r.payloadJson as { hash: string }).hash ===
      digest(await bytes(teamId, file.v))
  );
}
export async function read(ctx: Workspace, raw: Input) {
  const { teamId, tx } = ctx;
  const { groupId, q } = z
    .object({
      groupId: key.optional(),
      q: z.string().trim().max(100).optional(),
    })
    .strict()
    .parse(raw);
  const files = await scope(ctx, groupId);
  if (groupId && !files.length)
    throw new OperationError(404, "SCOPE_UNAVAILABLE");
  const rows = await tx.pageAnchoredQaThread.findMany({
    where: {
      teamId,
      roomId: { in: files.map((f) => f.roomId) },
      bidderGroupId: { in: files.map((f) => f.groupId) },
      status: "OPEN",
    },
    orderBy: { updatedAt: "desc" },
    take: 30,
  });
  const threads = [];
  const notifications = [];
  for (const row of rows) {
    const { id, version, questionText, pageNumber, anchorJson } = verified(
      domain,
      row,
    );
    const file = match(files, row);
    if (!file) continue;
    const valid = await current(teamId, file, row);
    const replies = [];
    if (valid) {
      const messages = await tx.pageQuestionReply.findMany({
        where: { teamId, threadId: id },
        orderBy: { revision: "asc" },
      });
      if (messages.length !== version - 1)
        throw new OperationError(409, "REPLY_GAP");
      for (const { checksum, ...r } of messages) {
        verified("page-reply", { ...r, auditChecksum: checksum });
        replies.push({ revision: r.revision, message: r.message });
      }
    }
    if (
      q &&
      (!valid ||
        ![questionText, ...replies.map((r) => r.message)].some((s) =>
          s.toLowerCase().includes(q.toLowerCase()),
        ))
    )
      continue;
    if (valid && replies.length)
      notifications.push({ id, groupId: file.groupId, version });
    threads.push({
      id,
      version,
      pageNumber,
      name: file.name,
      groupId: file.groupId,
      stale: !valid,
      question: valid ? questionText : null,
      anchor: valid ? anchorJson : null,
      replies,
    });
  }
  return {
    files: files.map(({ name, groupId, attachmentId, v }) => ({
      name,
      groupId,
      attachmentId,
      revision: v.versionNumber,
    })),
    threads,
    notifications,
  };
}
export async function write(ctx: Mutation, raw: Input) {
  const { tx, teamId, userId, method } = ctx;
  if (method === "POST") {
    const c = draft.parse(raw);
    const file = (await scope(ctx, c.groupId)).find(
      (f) => f.attachmentId === c.attachmentId,
    );
    if (!file) throw new OperationError(404, "SCOPE_UNAVAILABLE");
    const b = await bytes(teamId, file.v);
    const candidates = (await pdfPages(b))[c.page - 1]?.lines.filter((l) =>
      l.text.includes(c.quote),
    );
    if (candidates?.length !== 1)
      throw new OperationError(422, "SELECT_UNIQUE_QUOTE");
    const entry = sealed(domain, {
      id: randomUUID(),
      teamId,
      roomId: file.roomId,
      documentId: file.documentId,
      bidderGroupId: file.groupId,
      versionId: file.v.id,
      idempotencyKey: ctx.key,
      pageNumber: c.page,
      anchorJson: {
        quote: c.quote,
        box: candidates[0].box,
        revision: file.v.versionNumber,
      },
      questionText: c.question,
      status: "OPEN",
      version: 1,
      payloadJson: { attachmentId: file.attachmentId, hash: digest(b) },
      createdByUserId: userId,
    });
    await tx.pageAnchoredQaThread.create({ data: entry });
    return { target: entry.id, revision: 1 };
  }
  const args =
    method === "DELETE"
      ? ref.extend({ groupId: key }).parse(raw)
      : change.parse(raw);
  const { id, version, groupId } = args;
  const row = await tx.pageAnchoredQaThread.findFirst({
    where: { teamId, id, bidderGroupId: groupId, status: "OPEN" },
  });
  const file = row && match(await scope(ctx, groupId), verified(domain, row));
  if (!row || !file) throw new OperationError(404, "SCOPE_UNAVAILABLE");
  if (row.version !== version)
    throw new OperationError(409, "REVISION_CHANGED");
  if ("message" in args) {
    if (version > 100 || !(await current(teamId, file, row)))
      throw new OperationError(409, "ANCHOR_CHANGED");
    const reply = sealed("page-reply", {
      teamId,
      id: randomUUID(),
      threadId: id,
      authorId: userId,
      message: String(args.message),
      revision: version + 1,
    });
    const { auditChecksum, ...fields } = reply;
    await tx.pageQuestionReply.create({
      data: { ...fields, checksum: auditChecksum },
    });
  } else if (ctx.role !== "ADMIN" && row.createdByUserId !== userId)
    throw new OperationError(403, "OWNER_REQUIRED");
  const status = method === "DELETE" ? "CLOSED" : "OPEN";
  const next = sealed(domain, { ...row, status, version: version + 1 });
  await tx.pageAnchoredQaThread.update({
    where: { teamId, id, version },
    data: { status, version: version + 1, auditChecksum: next.auditChecksum },
  });
  return { target: id, revision: version + 1 };
}
