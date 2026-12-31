import type { Prisma } from "@prisma/client";

import { type ReadinessChecklist, readinessChecklistSchema } from "./schema";
import {
  type ReadinessIndexRow,
  buildReadinessIndex,
  scoreRoomReadiness,
} from "./scoring";
import { createReadinessChecklist } from "./templates";

export async function loadReadinessRoom(
  db: Pick<Prisma.TransactionClient, "dataroom">,
  teamId: string,
  dataroomId: string,
) {
  return db.dataroom.findUnique({
    where: { id: dataroomId, teamId },
    select: {
      id: true,
      name: true,
      isFrozen: true,
      readiness: { select: { revision: true, checklist: true } },
      folders: {
        select: { id: true, name: true, parentId: true, orderIndex: true },
        orderBy: { id: "asc" },
      },
      documents: {
        where: { document: { teamId } },
        orderBy: { id: "asc" },
        select: {
          id: true,
          folderId: true,
          orderIndex: true,
          document: {
            select: {
              id: true,
              name: true,
              updatedAt: true,
              versions: {
                where: { isPrimary: true },
                orderBy: [{ versionNumber: "desc" }, { id: "asc" }],
                // The scorer needs a second row to distinguish a single primary from an ambiguous upload.
                take: 2,
                select: { id: true, versionNumber: true, updatedAt: true },
              },
            },
          },
        },
      },
    },
  });
}

export type ReadinessRoom = NonNullable<
  Awaited<ReturnType<typeof loadReadinessRoom>>
>;

export function getSavedReadiness(room: ReadinessRoom) {
  return {
    revision: room.readiness?.revision ?? 0,
    checklist: room.readiness
      ? readinessChecklistSchema.parse(room.readiness.checklist)
      : createReadinessChecklist("general")!,
  };
}

export function indexReadinessRoom(room: ReadinessRoom) {
  return buildReadinessIndex(
    room.folders,
    room.documents.map((entry) => {
      const { document } = entry;
      const current = document.versions[0];
      const updatedAt = (
        current?.updatedAt ?? document.updatedAt
      ).toISOString();
      return {
        id: entry.id,
        name: document.name,
        folderId: entry.folderId,
        orderIndex: entry.orderIndex,
        version: `${current?.id ?? document.id}:${updatedAt}`,
        versionNumber: current?.versionNumber ?? 1,
        updatedAt,
      };
    }),
  );
}

export function hasCurrentNewConfirmations(
  before: ReadinessChecklist,
  after: ReadinessChecklist,
  index: ReadinessIndexRow[],
): boolean {
  const previous = new Map(
    before.items.map((item) => [item.id, item.confirmation]),
  );
  const versions = new Map(
    index.flatMap((row) =>
      row.type === "document" ? [[row.id, row.version] as const] : [],
    ),
  );
  return after.items.every(({ id, confirmation }) => {
    if (!confirmation) return true;
    const prior = previous.get(id);
    return (
      (prior?.documentId === confirmation.documentId &&
        prior.version === confirmation.version) ||
      versions.get(confirmation.documentId) === confirmation.version
    );
  });
}

export function presentReadiness(
  room: ReadinessRoom,
  checklist: ReadinessChecklist,
  revision: number,
  canWrite: boolean,
  index = indexReadinessRoom(room),
) {
  return {
    room: { id: room.id, name: room.name, isFrozen: room.isFrozen },
    canEdit: canWrite && !room.isFrozen,
    revision,
    checklist,
    ...scoreRoomReadiness(checklist, index),
  };
}

export type ReadinessSnapshot = ReturnType<typeof presentReadiness>;
