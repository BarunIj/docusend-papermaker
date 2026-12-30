import { createHash } from "node:crypto";

import prisma from "@/lib/prisma";
import { sealed, verified } from "@/lib/workspace-operations/proof";

import { primaryPdfVersion } from "./pdf";

export async function capture(s: {
  viewId: string;
  roomId: string;
  parentId: string;
  viewerId: string;
  linkId: string;
  documentId: string;
  page: number;
  versionNumber: number;
  end: number;
  duration: number;
  eventId: string;
}) {
  const now = Date.now();
  if (
    !s.viewId ||
    !s.roomId ||
    !s.parentId ||
    !s.viewerId ||
    !s.linkId ||
    !s.documentId ||
    !Number.isSafeInteger(s.page) ||
    s.page < 1 ||
    !Number.isSafeInteger(s.versionNumber) ||
    s.versionNumber < 1 ||
    !Number.isSafeInteger(s.end) ||
    !Number.isSafeInteger(s.duration) ||
    s.end > now + 1000 ||
    s.end < now - 60000 ||
    s.duration < 1000 ||
    !s.eventId ||
    s.eventId.length > 160
  )
    return;
  await prisma.$transaction(async (tx) => {
    const view = await tx.view.findFirst({
      where: {
        // Recheck the exact identity authenticated before the asynchronous
        // handoff. A reassigned visit cannot claim the previous reader's event.
        id: s.viewId,
        dataroomId: s.roomId,
        dataroomViewId: s.parentId,
        viewerId: s.viewerId,
        linkId: s.linkId,
        documentId: s.documentId,
        dataroom: { isFrozen: false },
        isArchived: false,
        verified: true,
        viewType: "DOCUMENT_VIEW",
      },
      select: {
        teamId: true,
        dataroom: { select: { teamId: true, id: true } },
        dataroomViewId: true,
        viewer: {
          select: { teamId: true, id: true, email: true, verified: true },
        },
        documentId: true,
        viewedAt: true,
        linkId: true,
      },
    });
    if (
      !view?.dataroom ||
      !view.viewer?.verified ||
      !view.documentId ||
      !view.dataroomViewId
    )
      return;
    const { teamId, id: roomId } = view.dataroom;
    if (
      (view.teamId !== null && view.teamId !== teamId) ||
      !view.viewer.email.trim() ||
      view.viewer.teamId !== teamId ||
      (await tx.userTeam.findFirst({
        where: {
          teamId,
          user: { email: { equals: view.viewer.email, mode: "insensitive" } },
        },
      }))
    )
      return;
    const parent = await tx.view.findFirst({
      where: {
        id: view.dataroomViewId,
        linkId: view.linkId,
        viewerId: view.viewer.id,
        dataroomId: roomId,
        verified: true,
        viewType: "DATAROOM_VIEW",
        OR: [{ teamId }, { teamId: null }],
        link: {
          teamId,
          dataroomId: roomId,
          isArchived: false,
          deletedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date(now) } }],
        },
        isArchived: false,
      },
    });
    if (!parent) return;
    const version = await tx.documentVersion.findFirst({
      where: {
        documentId: view.documentId,
        document: { teamId, datarooms: { some: { dataroomId: roomId } } },
        versionNumber: s.versionNumber,
        ...primaryPdfVersion,
        numPages: { gte: s.page },
      },
      select: { id: true, numPages: true },
    });
    if (!version?.numPages) return;
    const end = Math.min(now, s.end),
      dwellMs = Math.min(15000, s.duration, end - view.viewedAt.getTime());
    if (dwellMs < 1000) return;
    const viewerHash = sealed("reader", {
      teamId,
      email: view.viewer.email.trim().toLowerCase(),
    }).auditChecksum;
    const id = createHash("sha256")
      .update(JSON.stringify([teamId, s.viewId, version.id]))
      .digest("hex");
    const session = sealed("reader-session", {
      id,
      teamId,
      roomId,
      idempotencyKey: id,
      documentId: view.documentId,
      linkId: view.linkId,
      viewerHash,
      totalPages: version.numPages,
      status: "ACTIVE",
      totalDwellMs: 0,
      completionRate: 0,
      version: 1,
      createdByUserId: "verified-session",
      payloadJson: {
        viewId: s.viewId,
        parent: parent.id,
        versionId: version.id,
      },
    });
    const stored = await tx.investorAnalyticsSession.upsert({
      where: { id },
      update: {},
      create: session,
    });
    // A historical session must never receive another viewer's intervals.
    const original = verified("reader-session", stored);
    if (
      original.status !== "ACTIVE" ||
      original.viewerHash !== viewerHash ||
      original.linkId !== view.linkId ||
      original.roomId !== roomId ||
      original.documentId !== view.documentId ||
      (original.payloadJson as { parent: string }).parent !== parent.id
    )
      return;
    const sampleId = createHash("sha256")
      .update(JSON.stringify([id, s.eventId]))
      .digest("hex");
    const data = sealed("reading-interval", {
      id: sampleId,
      teamId,
      sessionId: id,
      pageNumber: s.page,
      dwellMs,
      serverLatency: Math.max(0, now - end),
      recordedAt: new Date(end),
    });
    await tx.investorPageDwellEvent.upsert({
      where: { id: sampleId },
      create: data,
      update: {},
    });
  });
}
