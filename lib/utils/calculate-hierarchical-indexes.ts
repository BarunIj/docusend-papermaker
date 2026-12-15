import { Prisma } from "@prisma/client";

import {
  type DataroomIndexItem,
  buildDataroomHierarchyIndex,
} from "@/lib/dataroom/index-order";
import prisma from "@/lib/prisma";

/**
 * Calculates and updates hierarchical indexes for all folders and documents in a dataroom
 */
export async function calculateAndUpdateHierarchicalIndexes(
  dataroomId: string,
): Promise<{ foldersUpdated: number; documentsUpdated: number }> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        // Consistent snapshot of folders and documents
        const folders = await tx.dataroomFolder.findMany({
          where: { dataroomId },
          select: {
            id: true,
            name: true,
            parentId: true,
            orderIndex: true,
          },
        });
        const documents = await tx.dataroomDocument.findMany({
          where: { dataroomId },
          select: {
            id: true,
            folderId: true,
            orderIndex: true,
            document: {
              select: {
                name: true,
              },
            },
          },
        });

        // Convert to unified format
        const allItems: DataroomIndexItem[] = [
          ...folders.map((folder) => ({
            id: folder.id,
            name: folder.name,
            orderIndex: folder.orderIndex,
            parentId: folder.parentId,
            type: "folder" as const,
          })),
          ...documents.map((doc) => ({
            id: doc.id,
            name: doc.document.name,
            orderIndex: doc.orderIndex,
            folderId: doc.folderId,
            type: "document" as const,
          })),
        ];

        const flattenedItems = buildDataroomHierarchyIndex(allItems);

        // Separate folders and documents for batch updates
        const folderUpdates = flattenedItems.filter(
          (item) => item.type === "folder",
        );
        const documentUpdates = flattenedItems.filter(
          (item) => item.type === "document",
        );

        // Apply all index changes with a single bulk UPDATE per chunk instead
        // of one round-trip per row. Issuing hundreds of sequential `update`
        // calls inside an interactive transaction routinely blows past
        // Prisma's default 5s transaction timeout (P2028) on larger datarooms.
        const CHUNK = 500;

        const bulkUpdateIndexes = async (
          table: Prisma.Sql,
          rows: Array<{ id: string; hierarchicalIndex: string }>,
        ) => {
          for (let i = 0; i < rows.length; i += CHUNK) {
            const chunk = rows.slice(i, i + CHUNK);
            const values = Prisma.join(
              chunk.map((r) => Prisma.sql`(${r.id}, ${r.hierarchicalIndex})`),
            );
            await tx.$executeRaw`
              UPDATE ${table} AS t
              SET "hierarchicalIndex" = data.idx::text, "updatedAt" = NOW()
              FROM (VALUES ${values}) AS data(id, idx)
              WHERE t.id = data.id::text
            `;
          }
        };

        await bulkUpdateIndexes(Prisma.sql`"DataroomFolder"`, folderUpdates);
        await bulkUpdateIndexes(
          Prisma.sql`"DataroomDocument"`,
          documentUpdates,
        );

        return {
          foldersUpdated: folderUpdates.length,
          documentsUpdated: documentUpdates.length,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        maxWait: 10_000,
        timeout: 120_000,
      },
    );
  } catch (error) {
    console.error(
      "Error calculating hierarchical indexes for",
      dataroomId,
      error,
    );
    const message = error instanceof Error ? error.message : "Unknown error";
    throw new Error(
      `Failed to calculate and update hierarchical indexes: ${message}`,
      { cause: error },
    );
  }
}

/**
 * Clears (removes) hierarchical indexes for all folders and documents in a dataroom
 * by setting their `hierarchicalIndex` back to null.
 */
export async function clearHierarchicalIndexes(
  dataroomId: string,
): Promise<{ foldersUpdated: number; documentsUpdated: number }> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const foldersResult = await tx.dataroomFolder.updateMany({
          where: { dataroomId, hierarchicalIndex: { not: null } },
          data: { hierarchicalIndex: null },
        });
        const documentsResult = await tx.dataroomDocument.updateMany({
          where: { dataroomId, hierarchicalIndex: { not: null } },
          data: { hierarchicalIndex: null },
        });

        return {
          foldersUpdated: foldersResult.count,
          documentsUpdated: documentsResult.count,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  } catch (error) {
    console.error("Error clearing hierarchical indexes for", dataroomId, error);
    const message = error instanceof Error ? error.message : "Unknown error";
    throw new Error(`Failed to clear hierarchical indexes: ${message}`, {
      cause: error,
    });
  }
}
