/** Internal review data. These records must never be returned through viewer APIs. */
export interface SourceChunk {
  id: string;
  text: string;
  page?: number;
  sheet?: string;
  cell?: string;
  paragraph?: number;
  /** Locally recognized raster text requires review against the original page. */
  ocr?: true;
}

export interface SourceDocument {
  documentId: string;
  versionId: string;
  documentName: string;
  chunks: SourceChunk[];
  hash?: string;
  warnings?: string[];
  textRequiresReview?: true;
}

export interface EvidenceReference {
  documentId: string;
  versionId: string;
  chunkId: string;
  quote: string;
  page?: number;
  sheet?: string;
  cell?: string;
  paragraph?: number;
  ocr?: true;
}

export const DOCUMENT_CATEGORIES = [
  "COMPANY_REGISTRATION",
  "INCORPORATION",
  "FINANCIAL_STATEMENTS",
  "REVENUE_REPORT",
  "TAX",
  "SHAREHOLDER_AGREEMENT",
  "CAP_TABLE",
  "LEGAL_CONTRACT",
  "EMPLOYEE_AGREEMENT",
  "INTELLECTUAL_PROPERTY",
  "BUSINESS_PLAN",
  "PITCH_DECK",
  "COMPLIANCE",
  "BANK_STATEMENT",
  "OTHER",
] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

export interface DocumentClassification {
  documentId: string;
  versionId: string;
  category: DocumentCategory;
  confidence: number;
  evidence: EvidenceReference[];
  method: "rules" | "ai" | "reviewer";
}

export const FACT_KEYS = [
  "company_name",
  "registration_number",
  "revenue",
  "expenses",
  "profit",
  "shareholder",
  "ownership_percentage",
  "contract_date",
  "expiration_date",
  "reporting_period",
  "signature_status",
] as const;
export type FactKey = (typeof FACT_KEYS)[number];

export interface ExtractedFact {
  id: string;
  key: FactKey;
  value: string | number;
  /** Company must be explicit in source, never inferred from a filename. */
  entity?: string;
  /** A shareholder or particular contract identifier, when explicitly stated. */
  subject?: string;
  period?: string;
  currency?: string;
  /** Numeric values are normalized to base units. */
  unit?: "amount" | "percent" | "date" | "text";
  definition?: string;
  confidence: number;
  evidence: EvidenceReference;
}

export type FindingSeverity =
  | "CRITICAL"
  | "HIGH"
  | "MEDIUM"
  | "LOW"
  | "INFORMATIONAL";
export type FindingStatus =
  | "OPEN"
  | "IN_REVIEW"
  | "RESOLVED"
  | "DISMISSED"
  | "STALE";
export interface AnalysisFinding {
  id: string;
  kind: string;
  title: string;
  description: string;
  severity: FindingSeverity;
  confidence: number;
  certainty: "RULE" | "POSSIBLE_INCONSISTENCY" | "NEEDS_HUMAN_REVIEW";
  evidence: EvidenceReference[];
  recommendation: string;
  status?: FindingStatus;
}

export const CHECKLIST_STATUSES = [
  "PRESENT",
  "MISSING",
  "INCOMPLETE",
  "EXPIRED",
  "INCONSISTENT",
  "NEEDS_HUMAN_REVIEW",
  "VERIFIED",
  "VERIFIED_BY_REVIEWER",
  "NOT_APPLICABLE",
] as const;
export type ChecklistStatus = (typeof CHECKLIST_STATUSES)[number];

export interface ChecklistRequirement {
  id: string;
  title: string;
  category: DocumentCategory;
  required: boolean;
  weight: number;
  status: ChecklistStatus;
  documentIds: string[];
  assignedTo?: string | null;
  deadline?: string | null;
  requestDescription?: string | null;
  /** Required exclusions need a recorded admin decision, not an AI decision. */
  exclusionApproved?: boolean;
  reviewReason?: string | null;
}

export interface ReadinessResult {
  score: number;
  confidence: "INSUFFICIENT" | "PARTIAL" | "REVIEWED";
  factors: {
    key: string;
    label: string;
    points: number;
    maximum: number;
    explanation: string;
  }[];
  requiredItems: number;
  completedItems: number;
  limitation: string;
}

export const REVIEW_LIMITATION =
  "This is an evidence-based review aid, not proof of authenticity, fraud detection, or legal, accounting, or investment advice. A qualified human reviewer must verify source documents and uncertain findings.";
