import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";

/** Invalidate prior evidence and record an internal notification inside the version transaction. */
export async function recordAuditVersionChange(
  tx: Prisma.TransactionClient,
  teamId: string,
  documentId: string,
  newVersionId: string,
) {
  const priorSources = await tx.auditDocument.findMany({
    where: {
      teamId,
      documentId,
      versionId: { not: newVersionId },
      status: { not: "STALE" },
    },
    select: {
      id: true,
      versionId: true,
      auditId: true,
      audit: { select: { dataroomId: true, settings: true } },
    },
  });
  if (!priorSources.length) return;

  const sourceIds = priorSources.map((source) => source.id);
  const oldVersionIds = priorSources.map((source) => source.versionId);
  const auditIds = [...new Set(priorSources.map((source) => source.auditId))];
  await tx.auditDocument.updateMany({
    where: { teamId, id: { in: sourceIds } },
    data: { status: "STALE" },
  });
  await tx.auditFinding.updateMany({
    where: {
      teamId,
      auditId: { in: auditIds },
      sourceVersionIds: { hasSome: oldVersionIds },
    },
    data: { stale: true },
  });
  await tx.auditChecklistItem.updateMany({
    where: {
      teamId,
      auditId: { in: auditIds },
      verifiedVersionIds: { hasSome: oldVersionIds },
    },
    data: { status: "NEEDS_HUMAN_REVIEW", verifiedVersionIds: [] },
  });

  const rooms = await tx.dataroomDocument.findMany({
    where: { documentId, dataroom: { teamId } },
    select: { dataroomId: true },
  });
  const roomIds = new Set(rooms.map((room) => room.dataroomId));
  const notifyRooms = new Set(
    priorSources.flatMap(({ audit }) => {
      const settings = audit.settings;
      if (!settings || typeof settings !== "object" || Array.isArray(settings))
        return [];
      return settings.notifyVersionChanges === true &&
        roomIds.has(audit.dataroomId)
        ? [audit.dataroomId]
        : [];
    }),
  );
  if (!notifyRooms.size) return;

  await tx.intelligenceNotification.createMany({
    skipDuplicates: true,
    data: [...notifyRooms].map((dataroomId) => ({
      teamId,
      kind: "AUDIT_DOCUMENT_REPLACED",
      title: "An audited document has a new version",
      body: "Review the new version and retry the associated audit to refresh its findings.",
      dedupeKey: createHash("sha256")
        .update(`audit-version:${dataroomId}:${newVersionId}`)
        .digest("hex"),
      payload: { dataroomId, documentId, versionId: newVersionId },
    })),
  });
}
