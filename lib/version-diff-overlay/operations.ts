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
  type Surface,
  bytes,
  digest,
  pdfPages,
  versionFields,
} from "@/lib/workspace-operations/pdf-source";
import { sealed, verified } from "@/lib/workspace-operations/proof";

const domain = "version-diff-overlay";
const ref = z
  .object({ id: z.string().uuid(), version: z.number().int().positive() })
  .strict();

const input = z
  .object({
    attachmentId: z.string().min(1).max(128),
    fromVersion: z.number().int().positive(),
    toVersion: z.number().int().positive(),
  })
  .strict()
  .refine((v) => v.toVersion > v.fromVersion);
async function sources({ tx, teamId, role }: Workspace, write = false) {
  const records = await tx.dataroomDocument.findMany({
    where: {
      dataroom: { teamId, isFrozen: false, ...visibleRooms(role, write) },
      document: { teamId, versions: { some: { type: "pdf" } } },
    },
    select: {
      id: true,
      dataroomId: true,
      document: {
        select: {
          id: true,
          name: true,
          versions: {
            where: { type: "pdf" },
            orderBy: { versionNumber: "desc" },
            select: versionFields,
            take: 20,
          },
        },
      },
    },
    orderBy: { id: "asc" },
    take: 100,
  });
  return records.filter((r) => r.document.versions.length >= 2);
}
type File = Awaited<ReturnType<typeof sources>>[number];
async function load(teamId: string, file: File, from: number, to: number) {
  const one = async (n: number) => {
    const version = file.document.versions.find((v) => v.versionNumber === n);
    if (!version) throw new OperationError(404, "REVISION_MISSING");
    const b = await bytes(teamId, version);
    return { id: version.id, hash: digest(b), b };
  };
  const [a, b] = await Promise.all([one(from), one(to)]);
  return { source: [a.id, a.hash, b.id, b.hash].join("."), a: a.b, b: b.b };
}
function difference(left: Surface[], right: Surface[]) {
  const before = left.flatMap((p) => p.lines),
    after = right.flatMap((p) => p.lines);
  if (before.length + after.length > 1600)
    throw new OperationError(422, "LINE_LIMIT");
  // Reserve unchanged lines first. A repeated heading on an earlier page
  // must never consume a later page's exact match.
  type Line = (typeof before)[number];
  const unchanged = new Set<Line>();
  const moved = new Set<Line>();
  const remaining = [...after];
  for (const line of before) {
    const index = remaining.findIndex(
      (other) =>
        other.page === line.page &&
        other.text === line.text &&
        String(other.box) === String(line.box),
    );
    if (index === -1) continue;
    unchanged.add(line);
    unchanged.add(remaining.splice(index, 1)[0]);
  }
  for (const line of before) {
    if (unchanged.has(line)) continue;
    const index = remaining.findIndex((other) => other.text === line.text);
    if (index === -1) continue;
    moved.add(line);
    moved.add(remaining.splice(index, 1)[0]);
  }
  const labels = (index: number, side: Surface[]) => {
    const page = side[index];
    if (!page) return null;
    const lines = page.lines
      .filter((line) => !unchanged.has(line))
      .map((line) => ({
        box: line.box,
        text: line.text,
        kind: moved.has(line) ? "Moved" : side === left ? "Removed" : "Added",
      }));
    return { width: page.width, height: page.height, image: page.image, lines };
  };
  const pages = Array.from(
    { length: Math.max(left.length, right.length) },
    (_, i) => {
      const a = left[i],
        b = right[i];
      const l = labels(i, left),
        r = labels(i, right);
      let changed = 0,
        minX = Infinity,
        minY = Infinity,
        maxX = 0,
        maxY = 0;
      const sameSize =
        a &&
        b &&
        a.width === b.width &&
        a.height === b.height &&
        a.stride === b.stride &&
        a.pixels.length === b.pixels.length;
      if (sameSize)
        for (let p = 0; p < a.pixels.length; p += 3) {
          if (
            a.pixels[p] === b.pixels[p] &&
            a.pixels[p + 1] === b.pixels[p + 1] &&
            a.pixels[p + 2] === b.pixels[p + 2]
          )
            continue;
          const x = (p % a.stride) / 3,
            y = Math.floor(p / a.stride);
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
          changed++;
        }
      const sx = sameSize ? (a.width * 3) / a.stride : 0,
        sy = sameSize ? (a.height * a.stride) / a.pixels.length : 0;
      const bounds =
        sameSize && changed
          ? [
              minX * sx,
              minY * sy,
              (1 + maxX - minX) * sx,
              (1 + maxY - minY) * sy,
            ]
          : null;
      const status = !l
        ? "Page added"
        : !r
          ? "Page removed"
          : !sameSize
            ? "Resized"
            : changed || l.lines.length || r.lines.length
              ? "Changed"
              : "Identical";
      return {
        number: i + 1,
        status,
        bounds: bounds?.map((v) => Number(v.toFixed(3))) ?? null,
        changedPixels: changed,
        left: l,
        right: r,
      };
    },
  );
  if (JSON.stringify(pages).length > 2500000)
    throw new OperationError(422, "PREVIEW_LIMIT");
  return pages;
}
// Summarize only what the authenticated source proves. Pair unique labels
// across page breaks, leaving repeated or ambiguous labels in the redline.
function summarize(pages: ReturnType<typeof difference>) {
  type Entry = { page: number; label: string; value: string };
  const before = new Map<string, Entry[]>();
  const after = new Map<string, Entry[]>();
  let added = 0,
    removed = 0,
    moved = 0;
  for (const page of pages) {
    for (const side of [page.left, page.right]) {
      for (const line of side?.lines ?? []) {
        if (line.kind === "Moved") {
          if (side === page.right) moved++;
          continue;
        }
        if (side === page.left) removed++;
        else added++;
        const match = /^([^:]{1,80}):\s*(.{1,200})$/.exec(line.text);
        if (!match) continue;
        const label = match[1].trim();
        const key = label.toLowerCase().replace(/\s+/g, " ");
        const value = match[2].trim();
        if (!key || !value) continue;
        const index = side === page.left ? before : after;
        const list = index.get(key) ?? [];
        list.push({ page: page.number, label, value });
        index.set(key, list);
      }
    }
  }
  const changes = [];
  for (const [key, earlier] of before) {
    const later = after.get(key);
    if (earlier.length !== 1 || later?.length !== 1) continue;
    if (earlier[0].value === later[0].value) continue;
    changes.push({
      label: earlier[0].label,
      from: earlier[0].value,
      to: later[0].value,
      fromPage: earlier[0].page,
      toPage: later[0].page,
    });
  }
  return { added, removed, moved, changes };
}

export async function read(ctx: Workspace, raw: Input) {
  z.object({}).strict().parse(raw);
  const docs = await sources(ctx);
  const documents = docs.map((d) => ({
    id: d.id,
    name: d.document.name,
    numbers: d.document.versions.map((v) => v.versionNumber),
  }));
  const rows = await ctx.tx.versionDiffOverlay.findMany({
    where: {
      teamId: ctx.teamId,
      roomId: { in: docs.map((d) => d.dataroomId) },
      status: { in: ["READY", "REVIEWED"] },
    },
    orderBy: { createdAt: "desc" },
    take: 3,
  });
  const reports = [];
  for (const row of rows) {
    const { id, version, fromVersion, toVersion, status, payloadJson } =
      verified(domain, row);
    const { attachmentId, source } = payloadJson as {
      attachmentId: string;
      source: string;
    };
    const file = docs.find(
      (d) =>
        d.id === attachmentId &&
        d.document.id === row.documentId &&
        d.dataroomId === row.roomId,
    );
    if (!file) continue;
    let stale = true;
    try {
      stale =
        (await load(ctx.teamId, file, fromVersion, toVersion)).source !==
        source;
    } catch (e) {
      if (!(e instanceof OperationError)) throw e;
    }
    reports.push({
      id,
      version,
      name: file.document.name,
      fromVersion,
      toVersion,
      status,
      stale,
      summary: stale
        ? null
        : summarize(row.deltasJson as unknown as ReturnType<typeof difference>),
      pages: stale ? [] : row.deltasJson,
    });
  }
  return { documents, reports };
}
export async function write(ctx: Mutation, raw: Input) {
  const { teamId, tx, method } = ctx;
  const start = Date.now();
  const v = method === "POST" ? null : ref.parse(raw);
  const old = v
    ? await tx.versionDiffOverlay.findFirst({
        where: { id: v.id, teamId, status: { not: "ARCHIVED" } },
      })
    : null;
  if (v && (!old || verified(domain, old).version !== v.version))
    throw new OperationError(409, "STALE_RESULT");
  const { attachmentId, fromVersion, toVersion } = old
    ? {
        attachmentId: (old.payloadJson as { attachmentId: string })
          .attachmentId,
        fromVersion: old.fromVersion,
        toVersion: old.toVersion,
      }
    : input.parse(raw);
  const file = (await sources(ctx, true)).find((d) => d.id === attachmentId);
  if (!file) throw new OperationError(404, "FILE_MISSING");
  if (old) {
    if (file.dataroomId !== old.roomId || file.document.id !== old.documentId)
      throw new OperationError(409, "STALE_RESULT");
    if (
      method === "PATCH" &&
      (old.status !== "READY" ||
        (await load(teamId, file, fromVersion, toVersion)).source !==
          (old.payloadJson as { source: string }).source)
    )
      throw new OperationError(409, "STALE_RESULT");
    const updated = sealed(domain, {
      ...old,
      status: method === "PATCH" ? "REVIEWED" : "ARCHIVED",
      version: old.version + 1,
    });
    await tx.versionDiffOverlay.update({
      where: { id: old.id, version: old.version, teamId },
      data: {
        version: updated.version,
        status: updated.status,
        auditChecksum: updated.auditChecksum,
      },
    });
    return { target: old.id, revision: updated.version };
  }
  const { a, b, source } = await load(teamId, file, fromVersion, toVersion);
  const deltasJson = difference(
    await pdfPages(a, true, 16),
    await pdfPages(b, true, 16),
  );
  const data = sealed(domain, {
    id: randomUUID(),
    teamId,
    roomId: file.dataroomId,
    idempotencyKey: ctx.key,
    documentId: file.document.id,
    fromVersion,
    toVersion,
    renderLatencyMs: Date.now() - start,
    deltasJson,
    status: "READY",
    version: 1,
    payloadJson: { source, attachmentId },
    createdByUserId: ctx.userId,
  });
  await tx.versionDiffOverlay.create({ data });
  return { target: data.id, revision: 1 };
}
