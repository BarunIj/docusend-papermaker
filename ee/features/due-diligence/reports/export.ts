import {
  type AnalysisFinding,
  type ChecklistRequirement,
  REVIEW_LIMITATION,
  type ReadinessResult,
} from "../types";

export interface AuditReport {
  auditId: string;
  title: string;
  dataroomName?: string;
  generatedAt: string;
  documents: {
    documentId: string;
    documentName: string;
    versionId: string;
    category?: string;
    status?: string;
  }[];
  checklist: ChecklistRequirement[];
  findings: AnalysisFinding[];
  readiness: ReadinessResult;
  reviewHistory?: {
    at: string;
    actor: string;
    action: string;
    reason?: string;
  }[];
}

/** Neutralize CSV formula injection before quoting any user-controlled field. */
export function csvCell(input: unknown): string {
  let value = input === null || input === undefined ? "" : String(input);
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(value)) value = `'${value}`;
  return `"${value.replace(/"/g, '""')}"`;
}

function locator(e: AnalysisFinding["evidence"][number]): string {
  return [
    e.documentId,
    `version ${e.versionId}`,
    e.page ? `page ${e.page}` : "",
    e.sheet ? `sheet ${e.sheet}` : "",
    e.cell ? `cell ${e.cell}` : "",
    e.paragraph ? `paragraph ${e.paragraph}` : "",
    `chunk ${e.chunkId}`,
  ]
    .filter(Boolean)
    .join("; ");
}

export function auditReportCsv(report: AuditReport): string {
  const rows: unknown[][] = [
    [
      "section",
      "id",
      "title",
      "status",
      "severity",
      "details",
      "source",
      "excerpt",
    ],
  ];
  rows.push([
    "overview",
    report.auditId,
    report.title,
    report.readiness.confidence,
    "",
    `Readiness ${report.readiness.score}/100. Generated ${report.generatedAt}. ${report.dataroomName || ""}`,
    "",
    "",
  ]);
  for (const f of report.readiness.factors)
    rows.push([
      "readiness",
      f.key,
      f.label,
      "",
      "",
      `${f.points}/${f.maximum}: ${f.explanation}`,
      "",
      "",
    ]);
  for (const d of report.documents)
    rows.push([
      "document",
      d.documentId,
      d.documentName,
      d.status,
      "",
      d.category,
      d.versionId,
      "",
    ]);
  for (const item of report.checklist)
    rows.push([
      "checklist",
      item.id,
      item.title,
      item.status,
      "",
      `Required: ${item.required}. Weight: ${item.weight}. Assigned: ${item.assignedTo || "unassigned"}. Deadline: ${item.deadline || "none"}. ${item.reviewReason || ""}`,
      item.documentIds.join("; "),
      "",
    ]);
  const severityOrder: Record<string, number> = {
    CRITICAL: 0,
    HIGH: 1,
    MEDIUM: 2,
    LOW: 3,
    INFORMATIONAL: 4,
  };
  for (const f of [...report.findings].sort(
    (a, b) => severityOrder[a.severity] - severityOrder[b.severity],
  )) {
    const evidence = f.evidence.length ? f.evidence : [undefined];
    evidence.forEach((e) =>
      rows.push([
        "finding",
        f.id,
        f.title,
        f.status || "OPEN",
        f.severity,
        `${f.certainty}; confidence ${f.confidence}. ${f.description} Action: ${f.recommendation}`,
        e ? locator(e) : "Checklist or processing rule; no source excerpt",
        e?.quote || "",
      ]),
    );
  }
  for (const h of report.reviewHistory || [])
    rows.push([
      "review",
      "",
      h.action,
      "",
      "",
      `${h.at}; ${h.actor}; ${h.reason || ""}`,
      "",
      "",
    ]);
  rows.push([
    "limitations",
    "",
    "Review limitations",
    "",
    "",
    REVIEW_LIMITATION,
    "",
    "",
  ]);
  return (
    "\uFEFF" +
    rows.map((row) => row.map(csvCell).join(",")).join("\r\n") +
    "\r\n"
  );
}

/** Render locally; document content is never sent to a PDF service or model. */
export async function auditReportPdf(report: AuditReport): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.setTitle(report.title);
  pdf.setSubject("Internal due diligence review report");
  pdf.setCreator("Papermark Due Diligence");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const width = 595.28,
    height = 841.89,
    margin = 42;
  let page = pdf.addPage([width, height]),
    y = height - margin;
  // Standard Helvetica cannot encode every script. Preserve full original UTF-8 in CSV.
  const printable = (text: string) =>
    text.normalize("NFKD").replace(/[^\x20-\x7E\n\t]/g, "?");
  const line = (text: string, heading = false) => {
    const size = heading ? 12 : 9;
    const chosen = heading ? bold : font;
    const available = width - margin * 2;
    for (const paragraph of printable(text).split(/\r?\n/)) {
      const words = paragraph.split(/\s+/),
        wrapped: string[] = [];
      let current = "";
      for (const word of words) {
        if (
          chosen.widthOfTextAtSize(`${current} ${word}`.trim(), size) >
            available &&
          current
        ) {
          wrapped.push(current);
          current = "";
        }
        // Split long identifiers so no source text is silently clipped.
        let rest = word;
        while (chosen.widthOfTextAtSize(rest, size) > available) {
          let length = Math.min(rest.length, 100);
          while (
            length > 1 &&
            chosen.widthOfTextAtSize(rest.slice(0, length), size) > available
          )
            length--;
          if (current) {
            wrapped.push(current);
            current = "";
          }
          wrapped.push(rest.slice(0, length));
          rest = rest.slice(length);
        }
        current = `${current} ${rest}`.trim();
      }
      wrapped.push(current);
      for (const value of wrapped) {
        if (y < margin + 15) {
          page = pdf.addPage([width, height]);
          y = height - margin;
        }
        page.drawText(value, {
          x: margin,
          y,
          size,
          font: chosen,
          color: heading ? rgb(0.12, 0.24, 0.4) : rgb(0.12, 0.12, 0.12),
        });
        y -= heading ? 19 : 13;
      }
    }
    y -= 4;
  };
  line(report.title, true);
  line(
    `Audit ${report.auditId} | ${report.dataroomName || "Data room"} | Generated ${report.generatedAt}`,
  );
  line("Executive summary", true);
  line(
    `Readiness ${report.readiness.score}/100 (${report.readiness.confidence}); ${report.documents.length} document versions; ${report.findings.filter((f) => !["RESOLVED", "DISMISSED"].includes(f.status || "OPEN")).length} open findings. ${report.readiness.completedItems}/${report.readiness.requiredItems} required checklist items complete.`,
  );
  report.readiness.factors.forEach((f) =>
    line(`${f.label}: ${f.points}/${f.maximum}. ${f.explanation}`),
  );
  line("Document inventory", true);
  report.documents.forEach((d) =>
    line(
      `${d.documentName} | ${d.documentId} | version ${d.versionId} | ${d.category || "unclassified"} | ${d.status || "unknown"}`,
    ),
  );
  line("Checklist", true);
  report.checklist.forEach((i) =>
    line(
      `${i.title}: ${i.status}. Required: ${i.required}. Assigned: ${i.assignedTo || "unassigned"}. Deadline: ${i.deadline || "none"}. ${i.reviewReason || ""}`,
    ),
  );
  line("Findings and evidence", true);
  for (const severity of [
    "CRITICAL",
    "HIGH",
    "MEDIUM",
    "LOW",
    "INFORMATIONAL",
  ]) {
    for (const f of report.findings.filter((f) => f.severity === severity)) {
      line(`${f.severity}: ${f.title} [${f.status || "OPEN"}]`, true);
      line(`${f.certainty}; confidence ${f.confidence}. ${f.description}`);
      for (const e of f.evidence) {
        line(locator(e));
        line(`Excerpt: ${e.quote}`);
      }
      line(`Recommended action: ${f.recommendation}`);
    }
  }
  if (report.reviewHistory?.length) {
    line("Review history", true);
    report.reviewHistory.forEach((h) =>
      line(`${h.at}: ${h.actor} - ${h.action}. ${h.reason || ""}`),
    );
  }
  line("Review limitations", true);
  line(REVIEW_LIMITATION);
  line(
    "PDF uses a basic Latin font; non-Latin characters appear as ?. Download the UTF-8 CSV to preserve original text and evidence excerpts exactly.",
  );
  for (const [index, p] of pdf.getPages().entries())
    p.drawText(`${index + 1} / ${pdf.getPageCount()}`, {
      x: width - margin - 40,
      y: 22,
      size: 8,
      font,
    });
  return pdf.save();
}
