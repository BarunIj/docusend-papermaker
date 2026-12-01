import assert from "node:assert/strict";
import test from "node:test";

import { parseCsv } from "../utils/csv-parse";
import { generateDataroomIndex } from "./index-generator";

test("room index escapes names and omits links when there is no base URL", async () => {
  const date = new Date(2025, 10, 25);
  const result = await generateDataroomIndex(
    {
      id: "link-1",
      dataroom: {
        id: "room-1",
        name: 'Funding, "draft"',
        createdAt: date,
        lastUpdatedAt: date,
        folders: [],
        documents: [
          {
            id: "room-doc-1",
            folderId: null,
            orderIndex: 1,
            createdAt: date,
            updatedAt: date,
            hierarchicalIndex: "1",
            document: { id: "doc-1", name: "=2+3", versions: [] },
          },
        ],
      },
    },
    { format: "csv", showHierarchicalIndex: true },
  );
  const { rows } = parseCsv(result.data.toString());
  assert.equal(rows[0].Name, 'Funding, "draft"');
  assert.equal(rows[0]["Online Link"], "");
  assert.equal(rows[1].Name, "'=2+3");
  assert.equal(rows[1].Index, "1");
  assert.equal(rows[1]["Online Link"], "");
});
