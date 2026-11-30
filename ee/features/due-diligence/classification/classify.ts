import { evidenceFor } from "../extraction/facts";
import {
  type DocumentCategory,
  type DocumentClassification,
  type SourceDocument,
} from "../types";

const rules: [DocumentCategory, RegExp][] = [
  [
    "COMPANY_REGISTRATION",
    /\b(?:certificate of registration|company registration|registration number|registered company)\b/i,
  ],
  [
    "INCORPORATION",
    /\b(?:certificate of incorporation|articles of (?:association|incorporation)|memorandum of association)\b/i,
  ],
  [
    "FINANCIAL_STATEMENTS",
    /\b(?:financial statements|balance sheet|income statement|cash flow statement|profit and loss)\b/i,
  ],
  [
    "REVENUE_REPORT",
    /\b(?:revenue report|sales report|revenue breakdown|revenue recognition)\b/i,
  ],
  [
    "TAX",
    /\b(?:tax return|tax assessment|corporation tax|income tax|tax filing)\b/i,
  ],
  [
    "SHAREHOLDER_AGREEMENT",
    /\b(?:shareholders? agreement|stockholders? agreement|voting agreement)\b/i,
  ],
  [
    "CAP_TABLE",
    /\b(?:cap(?:italization)? table|ownership percentage|fully diluted shares)\b/i,
  ],
  [
    "EMPLOYEE_AGREEMENT",
    /\b(?:employment agreement|employee agreement|employment contract)\b/i,
  ],
  [
    "INTELLECTUAL_PROPERTY",
    /\b(?:patent (?:application|assignment)|trademark registration|intellectual property|copyright assignment)\b/i,
  ],
  [
    "BUSINESS_PLAN",
    /\b(?:business plan|go.to.market strategy|operating plan)\b/i,
  ],
  [
    "PITCH_DECK",
    /\b(?:pitch deck|investor presentation|fundraising presentation|investment highlights)\b/i,
  ],
  [
    "COMPLIANCE",
    /\b(?:compliance certificate|regulatory compliance|compliance policy|compliance report)\b/i,
  ],
  [
    "BANK_STATEMENT",
    /\b(?:bank statement|opening balance|closing balance|account statement)\b/i,
  ],
  [
    "LEGAL_CONTRACT",
    /\b(?:service agreement|purchase agreement|contract date|effective date|governing law)\b/i,
  ],
];

export function classifyDocument(
  source: SourceDocument,
): DocumentClassification {
  const candidates = rules
    .map(([category, regex]) => {
      const matching = source.chunks.filter((chunk) => regex.test(chunk.text));
      return { category, chunks: matching, score: matching.length };
    })
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);
  const winner = candidates[0];
  const ambiguous = winner && candidates[1]?.score === winner.score;
  return {
    documentId: source.documentId,
    versionId: source.versionId,
    category: winner?.category || "OTHER",
    confidence: winner
      ? ambiguous ||
        source.textRequiresReview ||
        winner.chunks.every((chunk) => chunk.ocr)
        ? 0.5
        : Math.min(0.9, 0.65 + winner.score * 0.05)
      : 0,
    evidence:
      winner?.chunks.slice(0, 3).map((chunk) => evidenceFor(source, chunk)) ||
      [],
    method: "rules",
  };
}
