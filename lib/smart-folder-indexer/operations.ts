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
  pdfPages,
  versionFields,
} from "@/lib/workspace-operations/pdf-source";
import { sealed, verified } from "@/lib/workspace-operations/proof";

import { GENERAL_CATEGORY, MA_CATEGORY_RULES } from "./service";

const domain = "smart-folder-indexer";
const ref = z
  .object({ id: z.string().uuid(), version: z.number().int().positive() })
  .strict();

const rules = [...MA_CATEGORY_RULES, GENERAL_CATEGORY];
const patch = ref.extend({
  action: z.enum(["next", "assign", "approve"]),
  file: z.string().max(128).optional(),
  category: z.number().int().min(1).max(7).optional(),
});
type Entry = {
  file: string;
  name: string;
  category: number;
  position: number;
  confidence: number;
  manual: boolean;
};
async function rooms({ tx, teamId, role }: Workspace, roomId?: string) {
  return tx.dataroom.findMany({
    where: { teamId, id: roomId, isFrozen: false, ...visibleRooms(role, true) },
    select: { id: true, name: true },
    orderBy: { id: "asc" },
    take: 100,
  });
}
async function inventory({ tx, teamId }: Workspace, roomId: string) {
  const files = await tx.dataroomDocument.findMany({
    where: { dataroomId: roomId, document: { teamId } },
    orderBy: [{ orderIndex: "asc" }, { id: "asc" }],
    take: 2001,
    select: {
      id: true,
      orderIndex: true,
      folderId: true,
      document: {
        select: {
          id: true,
          name: true,
          versions: {
            where: { isPrimary: true },
            select: versionFields,
            take: 2,
          },
        },
      },
    },
  });
  if (files.length > 2000) throw new OperationError(422, "INDEX_LIMIT");
  const folders = await tx.dataroomFolder.findMany({
    where: { dataroomId: roomId },
    orderBy: { id: "asc" },
    select: { id: true, parentId: true, path: true, orderIndex: true },
  });
  return {
    files,
    source: sealed("manifest", { teamId, roomId, files, folders })
      .auditChecksum,
  };
}
function classify(text: string) {
  const words = " " + text.toLowerCase().replace(/[^a-z0-9&]+/g, " ") + " ";
  const matches = MA_CATEGORY_RULES.map((r) => ({
    index: r.index,
    count: r.keywords.filter((k) => words.includes(" " + k + " ")).length,
  })).sort((a, b) => b.count - a.count);
  const [first, second] = matches;
  if (first.count === second.count) return { category: 7, confidence: 0 };
  return {
    category: first.index,
    confidence: Math.min(98, 50 + 12 * first.count - 10 * second.count),
  };
}
function allocate(rows: Entry[], category: number) {
  return rows.reduce(
    (p, r) => (r.category === category ? Math.max(p, r.position + 1) : p),
    1,
  );
}
export async function read(ctx: Workspace, raw: Input) {
  z.object({}).strict().parse(raw);
  const list = await rooms(ctx);
  const batches = await ctx.tx.smartFolderIndexBatch.findMany({
    where: {
      teamId: ctx.teamId,
      dataroomId: { in: list.map((r) => r.id) },
      status: { in: ["INDEXING", "PENDING_REVIEW", "APPROVED"] },
    },
    take: 3,
    orderBy: { createdAt: "desc" },
  });
  const reports = [];
  for (const row of batches) {
    const {
      id,
      dataroomId,
      version,
      status,
      numberedTreeJson,
      payloadJson,
      fileCount,
    } = verified(domain, row);
    const stale =
      (await inventory(ctx, dataroomId)).source !==
      (payloadJson as { source: string }).source;
    const entries = stale
      ? []
      : (numberedTreeJson as Entry[]).sort(
          (a, b) => a.category - b.category || a.position - b.position,
        );
    reports.push({
      id,
      version,
      status,
      stale,
      fileCount,
      entries,
      roomId: dataroomId,
    });
  }
  return {
    rooms: list,
    reports,
    categories: rules.map((r) => ({ id: r.index, name: r.name })),
  };
}
export async function write(ctx: Mutation, raw: Input) {
  const start = Date.now(),
    { tx, teamId, method } = ctx;
  const edit = method === "PATCH" ? patch.parse(raw) : null;
  const v = method === "DELETE" ? ref.parse(raw) : edit;
  const old = v
    ? await tx.smartFolderIndexBatch.findFirst({
        where: { id: v.id, teamId, status: { not: "DISCARDED" } },
      })
    : null;
  if (v && (!old || verified(domain, old).version !== v.version))
    throw new OperationError(409, "STALE_BATCH");
  const roomId =
    old?.dataroomId ??
    z
      .object({ roomId: z.string().min(1).max(128) })
      .strict()
      .parse(raw).roomId;
  if (!(await rooms(ctx, roomId)).length)
    throw new OperationError(404, "ROOM_MISSING");
  const { source, files } = await inventory(ctx, roomId);
  const rows = (old?.numberedTreeJson ?? []) as Entry[];
  let status = old?.status ?? "INDEXING";
  if (method === "DELETE") status = "DISCARDED";
  else {
    if (
      !files.length ||
      (old && source !== (old.payloadJson as { source: string }).source)
    )
      throw new OperationError(409, "INDEX_CHANGED");
    if (!edit || edit.action === "next") {
      if (status !== "INDEXING")
        throw new OperationError(409, "ALREADY_INDEXED");
      // Only the committed number of classified attachments advances the cursor.
      const end = rows.length + 20;
      for (const file of files.slice(rows.length, end)) {
        const versions = file.document.versions,
          v = versions[0];
        let prediction = { category: 7, confidence: 0 };
        if (versions.length === 1 && v.type === "pdf") {
          try {
            const pages = await pdfPages(await bytes(teamId, v));
            prediction = classify(
              pages.flatMap((p) => p.lines.map((l) => l.text)).join(" "),
            );
          } catch (e) {
            if (!(e instanceof OperationError && e.status === 422)) throw e;
          }
        }
        rows.push({
          ...prediction,
          file: file.id,
          name: file.document.name,
          manual: false,
          position: allocate(rows, prediction.category),
        });
        if (Date.now() - start > 2200) break;
      }
      if (rows.length === files.length) status = "PENDING_REVIEW";
    } else {
      if (status !== "PENDING_REVIEW")
        throw new OperationError(409, "NOT_IN_REVIEW");
      if (edit.action === "approve") status = "APPROVED";
      else {
        const entry = rows.find((r) => r.file === edit.file);
        if (!entry || !edit.category)
          throw new OperationError(400, "SELECT_FILE_AND_CATEGORY");
        if (entry.category !== edit.category)
          entry.position = allocate(rows, edit.category);
        entry.category = edit.category;
        entry.manual = true;
      }
    }
    if ((await inventory(ctx, roomId)).source !== source)
      throw new OperationError(409, "INDEX_CHANGED");
  }
  // Keep fractional seconds across committed chunks. Review time and retries
  // must not count as classification work. Old batches stored whole seconds.
  const prior = old?.payloadJson as { processingMs?: number } | undefined;
  const processingMs =
    (prior?.processingMs ?? (old?.processingSecs ?? 0) * 1000) +
    (!v || edit?.action === "next" ? Math.max(0, Date.now() - start) : 0);
  const record = sealed(domain, {
    id: old?.id ?? randomUUID(),
    teamId,
    dataroomId: roomId,
    idempotencyKey: old?.idempotencyKey ?? ctx.key,
    numberedTreeJson: rows,
    fileCount: files.length,
    processingSecs: Math.floor(processingMs / 1000),
    status,
    version: (v?.version ?? 0) + 1,
    payloadJson: { source, processingMs },
    createdByUserId: ctx.userId,
  });
  if (v)
    await tx.smartFolderIndexBatch.update({
      where: { id: v.id, teamId, version: v.version },
      data: record,
    });
  else await tx.smartFolderIndexBatch.create({ data: record });
  return { target: record.id, revision: record.version };
}
