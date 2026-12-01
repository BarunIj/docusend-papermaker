import type { CellValue } from "exceljs";

import { parseDelimitedRows } from "@/lib/utils/csv-parse";

type Value = string | number | boolean | Date | null;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_CELLS = 1_000_000;

export type Spreadsheet = { name: string; rows: Value[][] };

function displayedValue(value: CellValue): Value {
  if (value == null) return null;
  if (typeof value !== "object" || value instanceof Date) return value;
  if ("result" in value) return displayedValue(value.result);
  if ("text" in value) return value.text;
  if ("richText" in value)
    return value.richText.map((part) => part.text).join("");
  if ("error" in value) return value.error;
  return null;
}

function verifyArchiveBudget(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const start = Math.max(0, buffer.byteLength - 65_557);
  for (let offset = buffer.byteLength - 22; offset >= start; offset--) {
    if (view.getUint32(offset, true) !== 0x06054b50) continue;
    if (offset + 22 + view.getUint16(offset + 20, true) !== buffer.byteLength)
      continue;
    const entries = view.getUint16(offset + 10, true);
    const length = view.getUint32(offset + 12, true);
    let cursor = view.getUint32(offset + 16, true);
    if (entries > 4096 || cursor + length !== offset) break;
    let expanded = 0;
    for (let i = 0; i < entries; i++) {
      if (cursor + 46 > offset || view.getUint32(cursor, true) !== 0x02014b50) {
        throw new Error("The spreadsheet archive is invalid.");
      }
      expanded += view.getUint32(cursor + 24, true);
      if (expanded > 128 * 1024 * 1024)
        throw new Error(
          "The spreadsheet would expand beyond the safe size limit.",
        );
      cursor +=
        46 +
        view.getUint16(cursor + 28, true) +
        view.getUint16(cursor + 30, true) +
        view.getUint16(cursor + 32, true);
    }
    if (cursor === offset) return;
    break;
  }
  throw new Error("The spreadsheet archive is invalid or too large.");
}

/** Read packaged Excel files or delimited text without evaluating formulas. */
export async function parseWorkbook(
  buffer: ArrayBuffer,
  filename = "",
): Promise<Spreadsheet[]> {
  if (buffer.byteLength > MAX_BYTES)
    throw new Error("Spreadsheets must be 32 MB or smaller.");
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    verifyArchiveBudget(buffer);
    const { default: ExcelJS } = await import("exceljs");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    let cells = 0;
    return workbook.worksheets.map((sheet) => {
      if (
        sheet.rowCount > 100_000 ||
        sheet.columnCount > 4096 ||
        (cells += sheet.rowCount * sheet.columnCount) > MAX_CELLS
      ) {
        throw new Error("The spreadsheet contains too many rows or columns.");
      }
      const rows = Array.from({ length: sheet.rowCount }, (_, index) => {
        const row = sheet.getRow(index + 1);
        return Array.from({ length: row.cellCount }, (_, cell) =>
          displayedValue(row.getCell(cell + 1).value),
        );
      });
      return { name: sheet.name, rows };
    });
  }
  if (
    (bytes[0] === 0xd0 && bytes[1] === 0xcf) ||
    /\.(xls|ods|xlsb)$/i.test(filename)
  ) {
    throw new Error(
      "Save this spreadsheet as .xlsx or .csv before importing it.",
    );
  }
  if (/\.(xlsx|xlsm)$/i.test(filename) || bytes.includes(0))
    throw new Error("The spreadsheet file is invalid.");
  const rows = parseDelimitedRows(
    new TextDecoder("utf-8", { fatal: true }).decode(buffer),
    /\.tsv$/i.test(filename) ? "\t" : ",",
  );
  if (
    rows.length > 100_000 ||
    rows.reduce((sum, row) => sum + row.length, 0) > MAX_CELLS
  ) {
    throw new Error("The spreadsheet contains too many rows or columns.");
  }
  return [{ name: "Sheet1", rows }];
}
