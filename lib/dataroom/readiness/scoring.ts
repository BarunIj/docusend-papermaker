import { buildDataroomHierarchyIndex } from "../index-order";
import type { ReadinessChecklist, ReadinessItem } from "./schema";

export type ReadinessFolder = {
  id: string;
  name: string;
  orderIndex: number | null;
  parentId: string | null;
};

export type ReadinessDocument = {
  id: string;
  name: string;
  orderIndex: number | null;
  folderId: string | null;
  version: string;
  versionNumber: number;
  updatedAt: string;
};

type IndexPosition = { hierarchicalIndex: string; folderPath: string };
export type ReadinessIndexRow = IndexPosition &
  (
    | { id: string; name: string; type: "folder" }
    | (ReadinessDocument & { type: "document" })
  );

export function buildReadinessIndex(
  folders: ReadinessFolder[],
  documents: ReadinessDocument[],
): ReadinessIndexRow[] {
  const folderById = new Map(folders.map((item) => [item.id, item]));
  const documentById = new Map(documents.map((item) => [item.id, item]));
  const numbered = buildDataroomHierarchyIndex([
    ...folders.map((item) => ({
      ...item,
      parentId:
        item.parentId && folderById.has(item.parentId) ? item.parentId : null,
      type: "folder" as const,
    })),
    ...documents.map((item) => ({
      ...item,
      folderId:
        item.folderId && folderById.has(item.folderId) ? item.folderId : null,
      type: "document" as const,
    })),
  ]);

  const index: ReadinessIndexRow[] = [];
  for (const position of numbered) {
    const { id, type, hierarchicalIndex, folderPath } = position;
    if (type === "folder") {
      const folder = folderById.get(id);
      if (folder)
        index.push({
          id,
          name: folder.name,
          type,
          hierarchicalIndex,
          folderPath: folderPath || "/",
        });
    } else {
      const document = documentById.get(id);
      if (document)
        index.push({
          ...document,
          type,
          hierarchicalIndex,
          folderPath: folderPath || "/",
        });
      documentById.delete(id);
    }
  }

  // Keep documents in a disconnected folder hierarchy visible for review.
  for (const document of documentById.values()) {
    index.push({
      ...document,
      type: "document",
      hierarchicalIndex: "",
      folderPath: "Unfiled",
    });
  }
  return index;
}

export const READINESS_STATUS_LABELS = {
  confirmed: "Confirmed",
  suggested: "Suggested match",
  review: "Needs review",
  missing: "Missing",
  "not-applicable": "Not applicable",
} as const;

export type ReadinessStatus = keyof typeof READINESS_STATUS_LABELS;
export type ReadinessResult = {
  item: ReadinessItem;
  status: ReadinessStatus;
  evidence: ReadinessDocument[];
  staleConfirmation: boolean;
  localMatchScore?: number;
};

const DIACRITICS = new RegExp("\\p{M}+", "gu");
const SEPARATORS = new RegExp("[^\\p{L}\\p{N}]+", "gu");
const DRAFT_WORDS = /\b(draft|sample|template|placeholder|example|blank)\b/;

function normalize(value: string) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .normalize("NFKD")
    .replace(DIACRITICS, "")
    .toLowerCase()
    .replace(SEPARATORS, " ")
    .trim();
}

export function scoreRoomReadiness(
  checklist: ReadinessChecklist,
  index: ReadinessIndexRow[],
) {
  const documents = index.flatMap((row) => {
    if (row.type !== "document") return [];
    const filename = normalize(row.name.replace(/\.[a-z0-9]{1,8}$/i, ""));
    return [
      {
        document: row,
        filename: ` ${filename} `,
        folder: ` ${normalize(row.folderPath.split("/").at(-1) ?? "")} `,
        draft: DRAFT_WORDS.test(filename),
      },
    ];
  });
  const byId = new Map(
    documents.map(({ document }) => [document.id, document]),
  );

  const results = checklist.items.map<ReadinessResult>((item) => {
    if (item.requirement === "not-applicable") {
      return {
        item,
        status: "not-applicable",
        evidence: [],
        staleConfirmation: false,
      };
    }

    const confirmed =
      item.confirmation && byId.get(item.confirmation.documentId);
    if (confirmed && confirmed.version === item.confirmation?.version) {
      return {
        item,
        status: "confirmed",
        evidence: [confirmed],
        staleConfirmation: false,
      };
    }

    const phrases = item.phrases.map(normalize).filter(Boolean);
    const matches = documents.flatMap(
      ({ document, filename, folder, draft }) => {
        let rank = 0;
        let strong = false;
        for (const phrase of phrases) {
          if (filename.includes(` ${phrase} `)) {
            rank = Math.max(rank, phrase.length + (draft ? 100 : 300));
            strong ||= !draft;
          } else if (folder.includes(` ${phrase} `)) {
            rank = Math.max(rank, phrase.length);
          }
        }
        return rank ? [{ document, rank, strong }] : [];
      },
    );
    matches.sort((a, b) => b.rank - a.rank);
    const evidence = [
      ...(confirmed ? [confirmed] : []),
      ...matches
        .map(({ document }) => document)
        .filter(({ id }) => id !== confirmed?.id),
    ].slice(0, 3);
    const staleConfirmation = !!item.confirmation;
    const status = staleConfirmation
      ? "review"
      : matches.some(({ strong }) => strong)
        ? "suggested"
        : evidence.length > 0
          ? "review"
          : "missing";
    return { item, status, evidence, staleConfirmation };
  });

  const required = results.filter(
    ({ item }) => item.requirement === "required",
  );
  const count = (status: ReadinessStatus) =>
    required.filter((row) => row.status === status).length;
  const confirmed = count("confirmed");
  const suggested = count("suggested");
  const total = required.length;
  const percentage = (covered: number) =>
    total ? Math.round((100 * covered) / total) : null;

  return {
    results,
    index,
    summary: {
      total,
      confirmed,
      suggested,
      needsReview: count("review"),
      missing: count("missing"),
      coveragePercent: percentage(confirmed + suggested),
      confirmedPercent: percentage(confirmed),
    },
  };
}
