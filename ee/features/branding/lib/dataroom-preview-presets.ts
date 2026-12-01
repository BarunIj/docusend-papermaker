import type { DataroomFolder } from "@prisma/client";

import type { DocumentVersion } from "@/components/view/viewer/dataroom-viewer";

/** Synthetic content shared by the branding preview. No workspace data is embedded. */
export function getDataroomPreviewDataset() {
  const date = new Date(Date.UTC(2025, 0, 15));
  const folders: DataroomFolder[] = [
    ["legal", "Legal", null, "/Legal"],
    ["finance", "Financials", null, "/Financials"],
    ["contracts", "Contracts", "legal", "/Legal/Contracts"],
  ].map(([id, name, parentId, path], orderIndex) => ({
    id: id!,
    name: name!,
    parentId,
    path: path!,
    dataroomId: "preview",
    icon: null,
    color: null,
    orderIndex,
    hierarchicalIndex: null,
    createdAt: date,
    updatedAt: date,
  }));

  const documents = [
    ["overview", "Company Overview.pdf", null],
    ["charter", "Company Charter.pdf", "Legal"],
    ["agreement", "Sample Agreement.pdf", "Contracts"],
    ["summary", "Financial Summary.pdf", "Financials"],
  ].map(([id, name, folderName]) => {
    const versions: DocumentVersion[] = [
      {
        id: `${id}-1`,
        type: "pdf",
        versionNumber: 1,
        hasPages: true,
        isVertical: true,
        updatedAt: date,
      },
    ];
    return {
      id: id!,
      name: name!,
      folderName,
      dataroomDocumentId: `preview-${id}`,
      downloadOnly: false,
      canDownload: false,
      hierarchicalIndex: null,
      versions,
    };
  });
  return { folders, documents };
}
