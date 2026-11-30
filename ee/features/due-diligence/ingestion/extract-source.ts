import { createHash } from "node:crypto";

import type { SourceChunk, SourceDocument } from "../types";
import { readOfficeArchive } from "./archive";
import { MAX_OCR_PAGES, MAX_OCR_PIXELS, ocrPng } from "./ocr";

export type { SourceChunk, SourceDocument } from "../types";

export const INGESTION_LIMITS = {
  bytes: 25_000_000,
  characters: 2_000_000,
  chunks: 30_000,
  pages: 500,
};
const SHEET_LIMITS = {
  sheets: 100,
  rows: 30_000,
  columns: 1000,
  cells: 30_000,
};
export const SUPPORTED_CONTENT_TYPES = [
  "application/pdf",
  "text/csv",
  "application/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;

export class ExtractionError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "ExtractionError";
  }
}

/** Converted versions can keep the original MIME; prefer actual signatures and validated Office extension. */
export function inferSourceContentType(
  bytes: Uint8Array,
  file: string,
  declared?: string | null,
): string {
  if (Buffer.from(bytes.subarray(0, 1024)).indexOf("%PDF-") >= 0)
    return "application/pdf";
  const path = file.split(/[?#]/)[0].toLowerCase();
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    if (path.endsWith(".xlsx"))
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    if (path.endsWith(".docx"))
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (path.endsWith(".csv")) return "text/csv";
  return (
    declared?.toLowerCase().split(";")[0].trim() || "application/octet-stream"
  );
}

export function parseCsv(text: string): string[][] {
  if (text.length > INGESTION_LIMITS.characters)
    throw new ExtractionError("TEXT_LIMIT", "CSV exceeds text limit");
  const rows: string[][] = [];
  let row: string[] = [],
    value = "",
    quoted = false,
    afterQuote = false;
  const push = () => {
    row.push(value);
    value = "";
    afterQuote = false;
    if (row.length > 1000)
      throw new ExtractionError("COLUMN_LIMIT", "Too many CSV columns");
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
        afterQuote = true;
      } else value += char;
    } else if (char === '"' && !value && !afterQuote) quoted = true;
    else if (char === ",") push();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      push();
      rows.push(row);
      row = [];
      if (rows.length > 30_000)
        throw new ExtractionError("ROW_LIMIT", "Too many CSV rows");
    } else {
      if (afterQuote && char.trim())
        throw new ExtractionError(
          "INVALID_CSV",
          "Unexpected content after CSV quote",
        );
      if (char === '"')
        throw new ExtractionError("INVALID_CSV", "Unexpected CSV quote");
      if (!afterQuote) value += char;
    }
  }
  if (quoted) throw new ExtractionError("INVALID_CSV", "Unclosed CSV quote");
  if (value || row.length || afterQuote) {
    push();
    rows.push(row);
  }
  return rows;
}

function columnName(index: number): string {
  let result = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  return result;
}

function xmlText(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
    (_, entity: string) => {
      if (entity[0] === "#") {
        const point =
          entity[1].toLowerCase() === "x"
            ? parseInt(entity.slice(2), 16)
            : parseInt(entity.slice(1), 10);
        return point > 0 &&
          point <= 0x10ffff &&
          !(point >= 0xd800 && point <= 0xdfff)
          ? String.fromCodePoint(point)
          : "";
      }
      return (
        { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<
          string,
          string
        >
      )[entity.toLowerCase()];
    },
  );
}

/** ExcelJS materializes cells. Check sparse coordinates and counts before it loads the workbook. */
function validateWorkbookDimensions(archive: Map<string, Buffer>) {
  let sheets = 0;
  let cells = 0;
  for (const [name, entry] of archive) {
    if (!/^xl\/worksheets\/[^/]+\.xml$/i.test(name)) continue;
    sheets++;
    if (sheets > SHEET_LIMITS.sheets)
      throw new ExtractionError("SHEET_LIMIT", "Workbook has too many sheets");
    let rows = 0;
    for (const tag of entry
      .toString("utf8")
      .matchAll(/<(row|c)(?=\s|\/?>)([^>]{0,1024})>/g)) {
      const address = tag[2].match(/\sr\s*=\s*(["'])([^"']+)\1/)?.[2];
      if (tag[1] === "row") {
        rows++;
        if (
          rows > SHEET_LIMITS.rows ||
          (address &&
            (!/^\d+$/.test(address) || Number(address) > SHEET_LIMITS.rows))
        ) {
          throw new ExtractionError(
            "SHEET_LIMIT",
            "Spreadsheet row limit exceeded",
          );
        }
        continue;
      }
      cells++;
      if (cells > SHEET_LIMITS.cells)
        throw new ExtractionError(
          "SHEET_LIMIT",
          "Workbook cell limit exceeded",
        );
      if (!address) continue;
      const coordinate = /^([A-Z]{1,3})(\d{1,6})$/.exec(address);
      const column = coordinate?.[1]
        .split("")
        .reduce((value, char) => value * 26 + char.charCodeAt(0) - 64, 0);
      if (
        !coordinate ||
        !column ||
        column > SHEET_LIMITS.columns ||
        Number(coordinate[2]) > SHEET_LIMITS.rows
      ) {
        throw new ExtractionError(
          "SHEET_LIMIT",
          "Spreadsheet cell exceeds safe dimensions",
        );
      }
    }
  }
}

export async function extractSourceDocument(
  input: {
    bytes: Uint8Array;
    contentType: string;
    documentId: string;
    versionId: string;
    documentName: string;
  },
  options: { signal?: AbortSignal; localOcr?: boolean } = {},
): Promise<SourceDocument & { hash: string; warnings: string[] }> {
  const { bytes, documentId, versionId, documentName } = input;
  const type = input.contentType.toLowerCase().split(";")[0].trim();
  const check = () => options.signal?.throwIfAborted();
  check();
  if (!bytes.length || bytes.length > INGESTION_LIMITS.bytes)
    throw new ExtractionError("FILE_SIZE", "File is empty or exceeds 25 MB");
  if (!(SUPPORTED_CONTENT_TYPES as readonly string[]).includes(type))
    throw new ExtractionError(
      "UNSUPPORTED_TYPE",
      "Supported types: searchable PDF, XLSX, CSV and DOCX",
    );
  const chunks: SourceChunk[] = [],
    warnings: string[] = [];
  let characters = 0;
  let textRequiresReview = false;
  const add = (text: string, locator: Omit<SourceChunk, "id" | "text">) => {
    check();
    const clean = text.replace(/\u0000/g, "").trim();
    if (!clean) return;
    characters += clean.length;
    if (
      characters > INGESTION_LIMITS.characters ||
      chunks.length >= INGESTION_LIMITS.chunks
    )
      throw new ExtractionError(
        "TEXT_LIMIT",
        "Extracted content exceeds safe analysis limits",
      );
    chunks.push({
      id: `${versionId}:${chunks.length + 1}`,
      text: clean,
      ...locator,
    });
  };
  if (type === "application/pdf") {
    if (Buffer.from(bytes.subarray(0, 1024)).indexOf("%PDF-") < 0)
      throw new ExtractionError(
        "FILE_SIGNATURE",
        "Content does not match PDF type",
      );
    const mupdf = await import("mupdf");
    const document = new mupdf.PDFDocument(bytes);
    try {
      if (document.needsPassword())
        throw new ExtractionError(
          "ENCRYPTED_PDF",
          "Password-protected PDFs require a decrypted version",
        );
      const pages = document.countPages();
      if (pages > INGESTION_LIMITS.pages)
        throw new ExtractionError("PAGE_LIMIT", "PDF exceeds 500 pages");
      let ocrPages = 0;
      let ocrSkipped = false;
      for (let page = 0; page < pages; page++) {
        check();
        const current = document.loadPage(page);
        try {
          const structured = current.toStructuredText("preserve-whitespace");
          let text: string;
          try {
            text = structured.asText();
          } finally {
            structured.destroy();
          }
          if (text.trim()) {
            add(text, { page: page + 1 });
          } else if (options.localOcr && ocrPages < MAX_OCR_PAGES) {
            ocrPages++;
            try {
              const [x0, y0, x1, y1] = current.getBounds();
              const width = x1 - x0;
              const height = y1 - y0;
              const scale = Math.min(
                2,
                Math.sqrt(MAX_OCR_PIXELS / (width * height)),
              );
              if (
                !Number.isFinite(scale) ||
                scale < 0.2 ||
                width <= 0 ||
                height <= 0 ||
                Math.max(width, height) * scale > 4096
              )
                throw new Error("Page exceeds OCR raster limits");
              const pixmap = current.toPixmap(
                mupdf.Matrix.scale(scale, scale),
                mupdf.ColorSpace.DeviceGray,
                false,
              );
              try {
                add(await ocrPng(pixmap.asPNG(), options.signal), {
                  page: page + 1,
                  ocr: true,
                });
              } finally {
                pixmap.destroy();
              }
            } catch (error) {
              check();
              if (error instanceof ExtractionError) throw error;
              ocrSkipped = true;
            }
          } else {
            ocrSkipped = true;
          }
        } finally {
          current.destroy();
        }
      }
      if (ocrSkipped)
        warnings.push(
          options.localOcr
            ? "Some PDF pages could not be read within local OCR limits and require manual review."
            : "Some PDF pages have no searchable text. Local OCR or manual review is required.",
        );
      if (chunks.some((chunk) => chunk.ocr))
        warnings.push(
          "Locally recognized text requires human verification against the source page.",
        );
      textRequiresReview = ocrSkipped || chunks.some((chunk) => chunk.ocr);
    } finally {
      document.destroy();
    }
  } else if (type.includes("spreadsheetml")) {
    // Validate size, CRC and expansion before allowing the XML parser to allocate.
    const archive = readOfficeArchive(bytes);
    if (!archive.has("xl/workbook.xml"))
      throw new ExtractionError(
        "FILE_SIGNATURE",
        "Content is not an XLSX workbook",
      );
    validateWorkbookDimensions(archive);
    const { default: ExcelJS } = await import("exceljs");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(bytes) as never);
    for (const sheet of workbook.worksheets) {
      if (
        sheet.rowCount > SHEET_LIMITS.rows ||
        sheet.columnCount > SHEET_LIMITS.columns
      )
        throw new ExtractionError(
          "SHEET_LIMIT",
          "Spreadsheet dimensions exceed safe limits",
        );
      sheet.eachRow((row, rowNumber) => {
        const cells: { column: number; text: string }[] = [];
        row.eachCell((cell, column) => {
          // Read cached formula results only. Never evaluate formulas, links or macros.
          const value = cell.value;
          if (
            value &&
            typeof value === "object" &&
            ("formula" in value || "sharedFormula" in value) &&
            value.result === undefined
          ) {
            warnings.push(
              `Formula ${sheet.name}!${cell.address} has no cached value and requires review.`,
            );
            return;
          }
          const text = cell.text;
          if (text) {
            add(text, {
              sheet: sheet.name,
              cell: `${columnName(column - 1)}${rowNumber}`,
            });
            cells.push({ column, text });
          }
        });
        if (cells.length > 1)
          add(cells.map((cell) => cell.text).join("\t"), {
            sheet: sheet.name,
            cell: `${columnName(cells[0].column - 1)}${rowNumber}:${columnName(cells[cells.length - 1].column - 1)}${rowNumber}`,
          });
      });
    }
  } else if (type.includes("wordprocessingml")) {
    const archive = readOfficeArchive(bytes);
    const document = archive.get("word/document.xml");
    if (!document)
      throw new ExtractionError(
        "FILE_SIGNATURE",
        "Content is not a DOCX document",
      );
    const xml = document.toString("utf8");
    if (/<!DOCTYPE|<!ENTITY/i.test(xml))
      throw new ExtractionError(
        "UNSAFE_XML",
        "Document entities are not supported",
      );
    let paragraph = 0;
    for (const match of xml.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)) {
      paragraph++;
      const text = [
        ...match[1].matchAll(
          /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br)\s*\/>/g,
        ),
      ]
        .map((run) =>
          run[2] ? (run[2] === "tab" ? "\t" : "\n") : xmlText(run[1]),
        )
        .join("");
      add(text, { paragraph });
    }
  } else {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true })
        .decode(bytes)
        .replace(/^\ufeff/, "");
    } catch {
      throw new ExtractionError(
        "INVALID_ENCODING",
        "CSV must be UTF-8 encoded",
      );
    }
    if (text.includes("\u0000"))
      throw new ExtractionError("FILE_SIGNATURE", "CSV contains binary data");
    const rows = parseCsv(text);
    rows.forEach((row, r) => {
      row.forEach((value, c) =>
        add(value, { sheet: "CSV", cell: `${columnName(c)}${r + 1}` }),
      );
      if (row.filter((value) => value.trim()).length > 1)
        add(row.join("\t"), {
          sheet: "CSV",
          cell: `A${r + 1}:${columnName(row.length - 1)}${r + 1}`,
        });
    });
  }
  check();
  return {
    documentId,
    versionId,
    documentName,
    chunks,
    hash: createHash("sha256").update(bytes).digest("hex"),
    warnings: [...new Set(warnings)].slice(0, 100),
    ...(textRequiresReview && { textRequiresReview: true as const }),
  };
}
