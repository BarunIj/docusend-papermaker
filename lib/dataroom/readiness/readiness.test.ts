import ExcelJS from "exceljs";
import assert from "node:assert/strict";
import test from "node:test";

import { type ReadinessSnapshot, hasCurrentNewConfirmations } from "./room";
import { type ReadinessItem, readinessChecklistSchema } from "./schema";
import {
  type ReadinessDocument,
  buildReadinessIndex,
  scoreRoomReadiness,
} from "./scoring";
import { READINESS_TEMPLATES, createReadinessChecklist } from "./templates";
import { generateReadinessWorkbook } from "./workbook";

function document(
  id: string,
  name: string,
  folderId: string | null = null,
): ReadinessDocument {
  return {
    id,
    name,
    folderId,
    orderIndex: null,
    version: `${id}-v1`,
    versionNumber: 1,
    updatedAt: "2026-06-01T00:00:00.000Z",
  };
}

function item(
  id: string,
  phrases: string[],
  options?: Partial<ReadinessItem>,
): ReadinessItem {
  return {
    id,
    title: id,
    section: "Financial",
    requirement: "required",
    phrases,
    ...options,
  };
}

test("each industry preset has a distinct, valid set of diligence items", () => {
  const industry = READINESS_TEMPLATES.filter(({ family }) => family !== null);
  assert.ok(industry.length > 50);
  assert.equal(
    new Set(READINESS_TEMPLATES.map(({ id }) => id)).size,
    READINESS_TEMPLATES.length,
  );
  assert.equal(
    new Set(industry.map(({ rules }) => JSON.stringify(rules))).size,
    industry.length,
  );
  for (const sector of industry) {
    const parsed = readinessChecklistSchema.parse(
      createReadinessChecklist(sector.id),
    );
    assert.ok(
      parsed.items.filter(({ section }) => section === "Industry").length >= 2,
      sector.name,
    );
  }
  const duplicate = item("duplicate", ["contract register"]);
  assert.equal(
    readinessChecklistSchema.safeParse({
      sector: "general",
      items: [duplicate, duplicate],
    }).success,
    false,
  );
});

test("numbers index entries in room order and keeps disconnected files available", () => {
  const files = [
    document("in-folder", "B.pdf", "folder"),
    document("root", "A.pdf"),
    document("orphan", "Old.xlsx", "cycle"),
  ];
  files[1].orderIndex = 3;
  const index = buildReadinessIndex(
    [
      {
        id: "folder",
        name: "Financial Reports",
        parentId: null,
        orderIndex: 1,
      },
      {
        id: "cycle",
        name: "Moved Folder",
        parentId: "cycle",
        orderIndex: null,
      },
    ],
    files,
  );
  assert.deepEqual(
    index.map(({ id, hierarchicalIndex, folderPath }) => [
      id,
      hierarchicalIndex,
      folderPath,
    ]),
    [
      ["folder", "1", "/"],
      ["in-folder", "1.1", "/Financial Reports"],
      ["root", "2", "/"],
      ["orphan", "", "Unfiled"],
    ],
  );
});

test("scores only required items and keeps weak matches out of coverage", () => {
  const index = buildReadinessIndex(
    [
      {
        id: "deal",
        parentId: null,
        name: "Litigation Disclosure",
        orderIndex: null,
      },
    ],
    [
      document("annual", "2025-financial_STATEMENTS.pdf"),
      document("cap", "Capitalisation-Table.xlsx"),
      document("unlabeled", "list.pdf", "deal"),
      document("sample", "Sample supplier agreements.docx"),
      document("false", "Soc 20 policy.pdf"),
    ],
  );
  const checklist = {
    sector: "general",
    items: [
      item("financials", ["financial statements"]),
      item("capital", ["capitalisation table"], {
        confirmation: { documentId: "cap", version: "cap-v1" },
      }),
      item("litigation", ["litigation disclosure"]),
      item("suppliers", ["supplier agreements"]),
      item("security", ["soc 2"]),
      item("optional", ["financial statements"], { requirement: "optional" }),
      item("ignored", ["financial statements"], {
        requirement: "not-applicable",
      }),
    ],
  };
  const { summary, results } = scoreRoomReadiness(checklist, index);
  assert.deepEqual(
    results.map(({ status }) => status),
    [
      "suggested",
      "confirmed",
      "review",
      "review",
      "missing",
      "suggested",
      "not-applicable",
    ],
  );
  assert.deepEqual(summary, {
    total: 5,
    confirmed: 1,
    suggested: 1,
    needsReview: 2,
    missing: 1,
    coveragePercent: 40,
    confirmedPercent: 20,
  });
  assert.equal(
    scoreRoomReadiness(
      { sector: "general", items: [checklist.items[6]] },
      index,
    ).summary.coveragePercent,
    null,
  );
});

test("changed files need review and new confirmations require a current room document", () => {
  const index = buildReadinessIndex([], [document("file", "Tax Return.pdf")]);
  const before = {
    sector: "general",
    items: [
      item("tax", ["tax return"], {
        confirmation: { documentId: "file", version: "file-v0" },
      }),
    ],
  };
  const [row] = scoreRoomReadiness(before, index).results;
  assert.equal(row.status, "review");
  assert.equal(row.staleConfirmation, true);
  assert.equal(scoreRoomReadiness(before, []).results[0].status, "review");
  assert.equal(hasCurrentNewConfirmations(before, before, index), true);
  const {
    items: [oldItem],
  } = before;
  assert.equal(
    hasCurrentNewConfirmations(
      before,
      {
        ...before,
        items: [
          {
            ...oldItem,
            confirmation: { documentId: "file", version: "file-v1" },
          },
        ],
      },
      index,
    ),
    true,
  );
  assert.equal(
    hasCurrentNewConfirmations(
      before,
      {
        ...before,
        items: [
          {
            ...oldItem,
            confirmation: { documentId: "different-room", version: "file-v1" },
          },
        ],
      },
      index,
    ),
    false,
  );
});

test("exports a workbook with the coverage, checklist, and document index as plain cells", async () => {
  const name = "=project notes.xlsx";
  const checklist = {
    sector: "general",
    items: [item("notes", ["project notes"])],
  };
  const index = buildReadinessIndex([], [document("sheet", name)]);
  const report: ReadinessSnapshot = {
    ...scoreRoomReadiness(checklist, index),
    room: { id: "room", name: "Acquisition", isFrozen: false },
    checklist,
    revision: 1,
    canEdit: true,
  };
  const workbook = new ExcelJS.Workbook();
  const content = new Uint8Array(await generateReadinessWorkbook(report));
  await workbook.xlsx.load(content.buffer);
  assert.deepEqual(
    workbook.worksheets.map(({ name }) => name),
    ["Readiness", "Checklist", "Document index"],
  );
  assert.equal(workbook.getWorksheet("Readiness")?.getCell("B4").value, "100%");
  assert.equal(
    workbook.getWorksheet("Checklist")?.getCell("D2").value,
    "Suggested match",
  );
  assert.equal(
    workbook.getWorksheet("Document index")?.getCell("B2").value,
    name,
  );
});
