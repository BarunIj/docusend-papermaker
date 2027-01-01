import { randomUUID } from "node:crypto";
import { z } from "zod";

import { visibleRooms } from "@/lib/multi-tier-vdr/access";
import {
  type Input,
  type Mutation,
  OperationError,
  type Workspace,
} from "@/lib/workspace-operations/endpoint";
import { sealed, verified } from "@/lib/workspace-operations/proof";

import { primaryPdfVersion } from "./pdf";

const domain = "investor-analytics";
const ref = z
  .object({ id: z.string().uuid(), version: z.number().int().positive() })
  .strict();
async function files(
  { tx, teamId, role }: Workspace,
  writing = false,
  id?: string,
) {
  const rows = await tx.dataroomDocument.findMany({
    where: {
      id,
      dataroom: { teamId, isFrozen: false, ...visibleRooms(role, writing) },
      document: {
        teamId,
        versions: { some: primaryPdfVersion },
      },
    },
    select: {
      id: true,
      dataroom: { select: { id: true, name: true } },
      document: {
        select: {
          id: true,
          name: true,
          versions: {
            where: { isPrimary: true },
            take: 2,
            select: { id: true },
          },
        },
      },
    },
    take: 100,
    orderBy: { id: "asc" },
  });
  return rows.flatMap((r) =>
    r.document.versions.length === 1
      ? [
          {
            id: r.id,
            roomId: r.dataroom.id,
            name: r.dataroom.name + " / " + r.document.name,
            versionId: r.document.versions[0].id,
            documentId: r.document.id,
          },
        ]
      : [],
  );
}
export async function report(
  { tx, teamId }: Workspace,
  file: Awaited<ReturnType<typeof files>>[number],
) {
  const now = new Date();
  const since = new Date(+now - 30 * 86400000);
  const recordedAt = { gte: since, lte: now };
  const sessions = await tx.investorAnalyticsSession.findMany({
    where: {
      teamId,
      roomId: file.roomId,
      documentId: file.documentId,
      payloadJson: { path: ["versionId"], equals: file.versionId },
      status: "ACTIVE",
      pageEvents: { some: { teamId, recordedAt } },
    },
    take: 1001,
  });
  if (sessions.length > 1000) throw new OperationError(409, "SESSION_LIMIT");
  const bindings = sessions.map((row) => {
    const s = verified("reader-session", row);
    const { viewId, parent } = s.payloadJson as {
      viewId: string;
      parent: string;
    };
    return {
      id: s.id,
      viewId,
      parent,
      linkId: s.linkId,
      viewerHash: s.viewerHash,
    };
  });
  const views = await tx.view.findMany({
    where: {
      id: { in: bindings.map((s) => s.viewId) },
      viewType: "DOCUMENT_VIEW",
      OR: [{ teamId }, { teamId: null }],
      verified: true,
      isArchived: false,
      dataroomId: file.roomId,
      documentId: file.documentId,
      viewer: { teamId, verified: true },
      link: {
        teamId,
        dataroomId: file.roomId,
        isArchived: false,
        deletedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    },
    select: {
      id: true,
      linkId: true,
      viewerId: true,
      viewer: { select: { email: true } },
      dataroomViewId: true,
    },
  });
  const staff = await tx.userTeam.findMany({
    where: { teamId },
    select: { user: { select: { email: true } } },
  });
  const internal = new Set(
    staff.map((s) => s.user.email?.trim().toLowerCase()),
  );
  const parents = await tx.view.findMany({
    where: {
      id: {
        in: views.flatMap((r) => (r.dataroomViewId ? [r.dataroomViewId] : [])),
      },
      verified: true,
      isArchived: false,
      dataroomId: file.roomId,
      viewType: "DATAROOM_VIEW",
      OR: [{ teamId }, { teamId: null }],
    },
    select: { id: true, linkId: true, viewerId: true },
  });
  // A valid room visit cannot stand in for another visitor's signed session.
  const byId = new Map(views.map((v) => [v.id, v]));
  const byParent = new Map(parents.map((p) => [p.id, p]));
  const allowed = new Map<string, string>();
  for (const session of bindings) {
    const view = byId.get(session.viewId);
    const parent = byParent.get(session.parent);
    const email = view?.viewer?.email.trim().toLowerCase();
    if (
      !view ||
      !parent ||
      !email ||
      internal.has(email) ||
      !view.viewerId ||
      view.dataroomViewId !== session.parent ||
      view.linkId !== session.linkId ||
      parent.linkId !== session.linkId ||
      parent.viewerId !== view.viewerId ||
      sealed("reader", { teamId, email }).auditChecksum !== session.viewerHash
    )
      continue;
    allowed.set(session.id, session.viewerHash);
  }
  const events = await tx.investorPageDwellEvent.findMany({
    where: {
      sessionId: { in: [...allowed.keys()] },
      teamId,
      recordedAt,
    },
    orderBy: [{ recordedAt: "asc" }, { id: "asc" }],
    take: 10001,
  });
  if (events.length > 10000) throw new OperationError(409, "SAMPLE_LIMIT");
  const last = new Map<string, number>(),
    byPage = new Map<number, Map<string, number>>();
  for (const row of events) {
    const e = verified("reading-interval", row),
      reader = allowed.get(e.sessionId)!;
    const end = +e.recordedAt,
      active = Math.min(end - (last.get(reader) ?? +since), e.dwellMs, 15000);
    if (active <= 0) continue;
    last.set(reader, end);
    const people = byPage.get(e.pageNumber) ?? new Map<string, number>();
    people.set(reader, (people.get(reader) ?? 0) + active);
    byPage.set(e.pageNumber, people);
  }
  return [...byPage]
    .flatMap(([pageNumber, people]) =>
      people.size >= 3
        ? [
            {
              pageNumber,
              readers: people.size,
              dwellMs: [...people.values()].reduce((a, b) => a + b, 0),
            },
          ]
        : [],
    )
    .sort((a, b) => a.pageNumber - b.pageNumber);
}
export async function read(ctx: Workspace, raw: Input) {
  z.object({}).strict().parse(raw);
  const documents = await files(ctx);
  const rows = await ctx.tx.investorReadingReport.findMany({
    where: {
      teamId: ctx.teamId,
      attachmentId: { in: documents.map((f) => f.id) },
      state: "CURRENT",
    },
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  const reports = [];
  for (const r of rows) {
    const { attachmentId, versionId, summary, id, version } = verified(
      domain,
      r,
    );
    const file = documents.find(
      (f) => f.id === attachmentId && f.versionId === versionId,
    );
    if (!file) continue;
    const live = await report(ctx, file);
    const valid =
      sealed("totals", { live }).auditChecksum ===
      sealed("totals", { live: summary }).auditChecksum;
    reports.push({
      id,
      version,
      name: file.name,
      stale: !valid,
      pages: valid ? live : [],
    });
  }
  return { documents, reports };
}
export async function write(ctx: Mutation, raw: Input) {
  const { tx, teamId, method } = ctx;
  const v = method === "POST" ? null : ref.parse(raw);
  const old = v
    ? await tx.investorReadingReport.findFirst({
        where: { id: v.id, teamId, state: "CURRENT" },
      })
    : null;
  if (v && (!old || verified(domain, old).version !== v.version))
    throw new OperationError(409, "STALE_REPORT");
  const attachmentId =
    old?.attachmentId ??
    z
      .object({ attachmentId: z.string().min(1).max(128) })
      .strict()
      .parse(raw).attachmentId;
  const [file] = await files(ctx, true, attachmentId);
  if (!file) throw new OperationError(404, "DOCUMENT_UNAVAILABLE");
  const summary = method === "DELETE" ? [] : await report(ctx, file);
  if (!summary.length && method !== "DELETE")
    throw new OperationError(409, "INSUFFICIENT_COHORT");
  const data = sealed(domain, {
    id: old?.id ?? randomUUID(),
    teamId,
    attachmentId,
    roomId: file.roomId,
    versionId: file.versionId,
    state: method === "DELETE" ? "ARCHIVED" : "CURRENT",
    summary,
    version: (v?.version ?? 0) + 1,
  });
  if (v)
    await tx.investorReadingReport.update({
      where: { id: v.id, version: v.version, teamId },
      data,
    });
  else await tx.investorReadingReport.create({ data });
  return { target: data.id, revision: data.version };
}
