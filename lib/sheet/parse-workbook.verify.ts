import { Workbook } from "exceljs";
import assert from "node:assert/strict";
import test from "node:test";

import { parseFoldersFromFile } from "@/lib/folders/parse-folder-import";

import { parseWorkbook } from "./parse-workbook";

test("reads XLSX with cached formulas, blank rows, zero, and false preserved", async () => {
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet("Evidence");
  sheet.getRow(1).values = ["Count", "Approved", "Formula"];
  sheet.getRow(3).values = [0, false, { formula: "A3+7", result: 7 }];
  const buffer = new Uint8Array(await workbook.xlsx.writeBuffer()).buffer;
  const [result] = await parseWorkbook(buffer, "example.xlsx");
  assert.equal(result.name, "Evidence");
  assert.deepEqual(result.rows, [
    ["Count", "Approved", "Formula"],
    [],
    [0, false, 7],
  ]);
});

test("CSV folder imports preserve quoted names, parents, and source lines", async () => {
  const file = new File(
    ['Hierarchy,Name\r\n1,"Legal, tax"\r\n\r\n1.1,Agreements\r\n1.2,\r\n'],
    "folders.csv",
  );
  const result = await parseFoldersFromFile(file);
  assert.equal(result.rows[0].name, "Legal, tax");
  assert.equal(result.rows[1].parentTempId, result.rows[0].tempId);
  assert.deepEqual(result.skipped, [{ row: 5, reason: "Missing folder name" }]);
});

test("legacy and corrupted archives get actionable errors", async () => {
  await assert.rejects(
    parseWorkbook(new Uint8Array([0xd0, 0xcf]).buffer, "old.xls"),
    /Save this spreadsheet/,
  );
  await assert.rejects(
    parseWorkbook(new Uint8Array([0x50, 0x4b]).buffer, "invalid.xlsx"),
    /archive is invalid/,
  );
});
