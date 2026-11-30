import {
  type AnalysisFinding,
  type ChecklistRequirement,
  type DocumentCategory,
  type DocumentClassification,
} from "../types";

type TemplateItem = [string, DocumentCategory, number];
export const CHECKLIST_TEMPLATES: Record<
  string,
  { title: string; description: string; items: TemplateItem[] }
> = {
  STARTUP_FUNDRAISING: {
    title: "Startup fundraising",
    description:
      "Editable starting point; not a statement of legal requirements.",
    items: [
      ["Incorporation documents", "INCORPORATION", 2],
      ["Capitalization table", "CAP_TABLE", 2],
      ["Financial statements", "FINANCIAL_STATEMENTS", 2],
      ["Investor pitch deck", "PITCH_DECK", 1],
      ["Shareholder agreement", "SHAREHOLDER_AGREEMENT", 1],
      ["Intellectual property records", "INTELLECTUAL_PROPERTY", 1],
    ],
  },
  BUSINESS_ACQUISITION: {
    title: "Business acquisition",
    description:
      "Customize scope with the deal's legal and financial advisers.",
    items: [
      ["Company registration", "COMPANY_REGISTRATION", 2],
      ["Financial statements", "FINANCIAL_STATEMENTS", 3],
      ["Tax filings", "TAX", 2],
      ["Material contracts", "LEGAL_CONTRACT", 2],
      ["Employee agreements", "EMPLOYEE_AGREEMENT", 1],
      ["Ownership register", "CAP_TABLE", 2],
    ],
  },
  INVESTMENT_EVALUATION: {
    title: "Investment evaluation",
    description: "Adapt to the investment mandate and reporting period.",
    items: [
      ["Business plan", "BUSINESS_PLAN", 1],
      ["Financial statements", "FINANCIAL_STATEMENTS", 3],
      ["Revenue report", "REVENUE_REPORT", 2],
      ["Capitalization table", "CAP_TABLE", 2],
      ["Compliance records", "COMPLIANCE", 1],
    ],
  },
  CORPORATE_REVIEW: {
    title: "Corporate document review",
    description: "A configurable corporate record inventory.",
    items: [
      ["Company registration", "COMPANY_REGISTRATION", 2],
      ["Incorporation documents", "INCORPORATION", 2],
      ["Shareholder agreement", "SHAREHOLDER_AGREEMENT", 2],
      ["Material contracts", "LEGAL_CONTRACT", 1],
      ["Compliance records", "COMPLIANCE", 1],
    ],
  },
  FINANCIAL_REVIEW: {
    title: "General financial review",
    description:
      "Set relevant periods and supporting evidence with a qualified reviewer.",
    items: [
      ["Financial statements", "FINANCIAL_STATEMENTS", 3],
      ["Revenue report", "REVENUE_REPORT", 2],
      ["Bank statements", "BANK_STATEMENT", 2],
      ["Tax documents", "TAX", 2],
    ],
  },
};

export function createChecklist(
  templateId = "STARTUP_FUNDRAISING",
): ChecklistRequirement[] {
  const key = templateId.toUpperCase().replace(/[ -]/g, "_");
  const aliases: Record<string, string> = {
    CORPORATE_DOCUMENT_REVIEW: "CORPORATE_REVIEW",
    GENERAL_FINANCIAL_REVIEW: "FINANCIAL_REVIEW",
  };
  const template = CHECKLIST_TEMPLATES[aliases[key] || key];
  if (!template) throw new Error("Unknown checklist template");
  return template.items.map(([title, category, weight], i) => ({
    id: `${aliases[key] || key}:${i + 1}`,
    title,
    category,
    weight,
    required: true,
    status: "MISSING",
    documentIds: [],
  }));
}

/** Never replace manual verification, explicit exclusions or review assignments. */
export function reconcileChecklist(
  items: ChecklistRequirement[],
  classifications: DocumentClassification[],
  findings: AnalysisFinding[] = [],
): ChecklistRequirement[] {
  return items.map((item) => {
    if (
      ["VERIFIED", "VERIFIED_BY_REVIEWER", "NOT_APPLICABLE"].includes(
        item.status,
      )
    )
      return { ...item };
    const matching = classifications.filter(
      (c) => c.category === item.category,
    );
    const ids = [...new Set(matching.map((c) => c.documentId))];
    const relevant = findings.filter(
      (f) =>
        !["RESOLVED", "DISMISSED"].includes(f.status || "OPEN") &&
        f.evidence.some((e) => ids.includes(e.documentId)),
    );
    const status = !matching.length
      ? "MISSING"
      : relevant.some((f) => f.kind === "EXPIRED_DOCUMENT")
        ? "EXPIRED"
        : relevant.some((f) => f.kind === "CONFLICTING_FACTS")
          ? "INCONSISTENT"
          : matching.every((c) => c.confidence < 0.6)
            ? "NEEDS_HUMAN_REVIEW"
            : "PRESENT";
    return { ...item, documentIds: ids, status };
  });
}

export function missingDocumentFindings(
  items: ChecklistRequirement[],
): AnalysisFinding[] {
  return items
    .filter((item) => item.required && item.status === "MISSING")
    .map((item) => ({
      id: `missing:${item.id}`,
      kind: "MISSING_DOCUMENT",
      title: `Missing: ${item.title}`,
      description: `No current document satisfies the workspace's editable requirement: ${item.title}.`,
      severity: "MEDIUM",
      confidence: 1,
      certainty: "RULE",
      evidence: [],
      recommendation:
        "Confirm this requirement applies, then request the document or record an authorized exclusion.",
    }));
}
