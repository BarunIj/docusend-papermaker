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
  const labels = (index: number, side: Surface[], other: typeof before) => {
    const page = side[index];
    if (!page) return null;
    const lines = page.lines.flatMap((l) => {
      const same = other.findIndex(
        (o) =>
          o.text === l.text &&
          o.page === l.page &&
          String(o.box) === String(l.box),
      );
      const match =
        same >= 0 ? same : other.findIndex((o) => o.text === l.text);
      if (match >= 0) other.splice(match, 1);
      if (same >= 0) return [];
      return [
        {
          box: l.box,
          text: l.text,
          kind: match >= 0 ? "Moved" : side === left ? "Removed" : "Added",
        },
      ];
    });
    return { width: page.width, height: page.height, image: page.image, lines };
  };
  const pages = Array.from(
    { length: Math.max(left.length, right.length) },
    (_, i) => {
      const a = left[i],
        b = right[i];
      const l = labels(i, left, after),
        r = labels(i, right, before);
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
