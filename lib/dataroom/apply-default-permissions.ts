import {
  DefaultPermissionStrategy,
  ItemType,
  type Prisma,
  type RootItemAccess,
} from "@prisma/client";

import { revalidateLinksForDataroom } from "@/lib/api/links/revalidate";
import prisma from "@/lib/prisma";

import { resolveRootItemAccessFlags } from "./root-item-access";

type AttachedDocument = { id: string; folderId: string | null };
type Defaults = {
  groupStrategy: DefaultPermissionStrategy;
  groupRootItemAccess: RootItemAccess;
  linkStrategy: DefaultPermissionStrategy;
  linkRootItemAccess: RootItemAccess;
};

async function applyDefaults(
  tx: Prisma.TransactionClient,
  dataroomId: string,
  teamId: string,
  documentIds: string[],
  defaults: Defaults,
) {
  if (
    defaults.groupStrategy !== "INHERIT_FROM_PARENT" &&
    defaults.linkStrategy !== "INHERIT_FROM_PARENT"
  )
    return;
  const documents = await tx.dataroomDocument.findMany({
    where: { id: { in: documentIds }, dataroomId, document: { teamId } },
    select: { id: true, folderId: true },
  });
  const folderIds = [
    ...new Set(
      documents.flatMap((doc) => (doc.folderId ? [doc.folderId] : [])),
    ),
  ];
  const matchingFolders = await tx.dataroomFolder.findMany({
    where: { id: { in: folderIds }, dataroomId },
    select: { id: true },
  });
  const validFolderIds = matchingFolders.map((folder) => folder.id);
  const itemType = ItemType.DATAROOM_DOCUMENT;

  if (defaults.groupStrategy === "INHERIT_FROM_PARENT") {
    const groups = await tx.viewerGroup.findMany({
      where: { dataroomId, teamId },
      select: { id: true },
    });
    const parentPermissions = await tx.viewerGroupAccessControls.findMany({
      where: {
        groupId: { in: groups.map((group) => group.id) },
        itemId: { in: validFolderIds },
        itemType: "DATAROOM_FOLDER",
      },
      select: { groupId: true, itemId: true, canView: true, canDownload: true },
    });
    const rootFlags = resolveRootItemAccessFlags(defaults.groupRootItemAccess);
    for (const { id, folderId } of documents) {
      const grants = folderId
        ? parentPermissions
            .filter((row) => row.itemId === folderId)
            .map(({ itemId: _, ...row }) => row)
        : rootFlags
          ? groups.map((group) => ({ groupId: group.id, ...rootFlags }))
          : [];
      if (grants.length)
        await tx.viewerGroupAccessControls.createMany({
          data: grants.map((grant) => ({ ...grant, itemId: id, itemType })),
          skipDuplicates: true,
        });
    }
  }

  if (defaults.linkStrategy === "INHERIT_FROM_PARENT") {
    const groups = await tx.permissionGroup.findMany({
      where: { dataroomId, teamId },
      select: { id: true },
    });
    const parentPermissions = await tx.permissionGroupAccessControls.findMany({
      where: {
        groupId: { in: groups.map((group) => group.id) },
        itemId: { in: validFolderIds },
        itemType: "DATAROOM_FOLDER",
      },
      select: {
        groupId: true,
        itemId: true,
        canView: true,
        canDownload: true,
        canDownloadOriginal: true,
      },
    });
    const rootFlags = resolveRootItemAccessFlags(defaults.linkRootItemAccess);
    for (const { id, folderId } of documents) {
      const grants = folderId
        ? parentPermissions
            .filter((row) => row.itemId === folderId)
            .map(({ itemId: _, ...row }) => row)
        : rootFlags
          ? groups.map((group) => ({
              groupId: group.id,
              ...rootFlags,
              canDownloadOriginal: false,
            }))
          : [];
      if (grants.length)
        await tx.permissionGroupAccessControls.createMany({
          data: grants.map((grant) => ({ ...grant, itemId: id, itemType })),
          skipDuplicates: true,
        });
    }
  }
}

export async function applyDataroomDocumentPermissionDefaults({
  dataroomId,
  dataroomDocuments,
  ...defaults
}: Defaults & { dataroomId: string; dataroomDocuments: AttachedDocument[] }) {
  await prisma.$transaction(
    async (tx) => {
      const room = await tx.dataroom.findUnique({
        where: { id: dataroomId },
        select: { teamId: true },
      });
      if (!room) return;
      await applyDefaults(
        tx,
        dataroomId,
        room.teamId,
        dataroomDocuments.map((doc) => doc.id),
        defaults,
      );
    },
    { timeout: 30_000 },
  );
}

export async function onDataroomDocumentsAttached({
  dataroomId,
  dataroomDocuments,
  schedule,
}: {
  dataroomId: string;
  dataroomDocuments: AttachedDocument[];
  schedule?: (task: Promise<unknown>) => void;
}) {
  await prisma.$transaction(
    async (tx) => {
      const room = await tx.dataroom.findUnique({
        where: { id: dataroomId },
        select: {
          teamId: true,
          defaultGroupPermissionStrategy: true,
          defaultGroupRootItemAccess: true,
          defaultPermissionStrategy: true,
          defaultRootItemAccess: true,
        },
      });
      if (!room) return;
      await applyDefaults(
        tx,
        dataroomId,
        room.teamId,
        dataroomDocuments.map((doc) => doc.id),
        {
          groupStrategy: room.defaultGroupPermissionStrategy,
          groupRootItemAccess: room.defaultGroupRootItemAccess,
          linkStrategy: room.defaultPermissionStrategy,
          linkRootItemAccess: room.defaultRootItemAccess,
        },
      );
    },
    { timeout: 30_000 },
  );
  const revalidation = revalidateLinksForDataroom(dataroomId);
  if (schedule) schedule(revalidation);
  else await revalidation;
}
