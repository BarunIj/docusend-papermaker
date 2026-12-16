import ExcelJS from "exceljs";

import type { ReadinessSnapshot } from "./room";
import { READINESS_STATUS_LABELS } from "./scoring";
import { READINESS_TEMPLATES } from "./templates";

export async function generateReadinessWorkbook(report: ReadinessSnapshot) {
  const workbook = new ExcelJS.Workbook();
  workbook.title = "M&A Readiness";

  const sector =
    READINESS_TEMPLATES.find(({ id }) => id === report.checklist.sector)
      ?.name ?? report.checklist.sector;
  const { summary } = report;
  const overview = workbook.addWorksheet("Readiness");
  overview.columns = [{ width: 32 }, { width: 65 }];
  overview.addRows([
    ["Room", report.room.name],
    ["Industry checklist", sector],
    ["Required items", summary.total],
    [
      "Evidence coverage",
      summary.coveragePercent === null
        ? "No required items"
        : `${summary.coveragePercent}%`,
    ],
    [
      "Confirmed coverage",
      summary.confirmedPercent === null
        ? "No required items"
        : `${summary.confirmedPercent}%`,
    ],
    ["Needs review", summary.needsReview],
    ["Missing", summary.missing],
    ["Generated (UTC)", new Date().toISOString()],
    [
      "Scoring",
      "Suggested matches use filenames. Confirm evidence after reviewing the document.",
    ],
  ]);
  overview.getColumn(1).font = { bold: true };

  const checklist = workbook.addWorksheet("Checklist");
  checklist.columns = [
    { header: "Section", width: 19 },
    { header: "Item", width: 43 },
    { header: "Requirement", width: 20 },
    { header: "Status", width: 20 },
    { header: "Evidence", width: 63 },
    { header: "Local AI relevance (0–100)", width: 25 },
  ];
  for (const { item, status, evidence, localMatchScore } of report.results) {
    checklist.addRow([
      item.section,
      item.title,
      item.requirement === "not-applicable"
        ? "Not applicable"
        : item.requirement === "required"
          ? "Required"
          : "Optional",
      READINESS_STATUS_LABELS[status],
      evidence
        .map((entry) => `${entry.name} (v${entry.versionNumber})`)
        .join("\n"),
      localMatchScore ?? null,
    ]);
  }
  checklist.getColumn(5).alignment = { wrapText: true, vertical: "top" };

  const index = workbook.addWorksheet("Document index");
  index.columns = [
    { header: "Index", width: 12 },
    { header: "Name", width: 44 },
    { header: "Type", width: 16 },
    { header: "Folder", width: 44 },
    { header: "Current version", width: 17 },
    { header: "Updated (UTC)", width: 26 },
  ];
  for (const entry of report.index) {
    index.addRow([
      entry.hierarchicalIndex,
      entry.name,
      entry.type === "folder" ? "Folder" : "Document",
      entry.folderPath,
      entry.type === "document" ? entry.versionNumber : null,
      entry.type === "document" ? entry.updatedAt : null,
    ]);
  }
  for (const sheet of [checklist, index]) {
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
