import type { IntelligenceMember } from "@/ee/features/deal-intelligence/components/contracts";

export type EvidenceReference = {
  documentId: string;
  versionId?: string;
  documentName?: string;
  page?: number;
  pageNumber?: number;
  sheet?: string;
  cell?: string;
  table?: string | number;
  row?: number;
  paragraph?: number;
  chunkId?: string;
  excerpt?: string;
  quote?: string;
  location?: string;
};
export type AuditVersion = {
  id: string;
  versionNumber?: number;
  createdAt?: string;
  isPrimary?: boolean;
};
export type AuditDocument = {
  id: string;
  documentId: string;
  versionId?: string;
  name?: string;
  title?: string;
  document?: { id?: string; name?: string; versions?: AuditVersion[] };
  versions?: AuditVersion[];
  status: string;
  classification?:
    | { category?: string; confidence?: number; evidence?: EvidenceReference[] }
    | string
    | null;
  extraction?: {
    text?: string;
    source?: string;
    [key: string]: unknown;
  } | null;
  facts?: unknown[] | null;
  error?: string | null;
  updatedAt?: string;
};
export type AuditChecklistItem = {
  id: string;
  title: string;
  category?: string;
  description?: string | null;
  status: string;
  required: boolean;
  weight?: number;
  assigneeId?: string | null;
  dueAt?: string | null;
  matchedDocumentIds?: string[];
  resolution?: string | null;
};
export type AuditFinding = {
  id: string;
  severity: string;
  kind: string;
  title: string;
  description: string;
  status: string;
  evidence?: EvidenceReference[];
  confidence?: number | string | null;
  certainty?: string;
  recommendation?: string;
  assigneeId?: string | null;
  resolution?: string | null;
  stale?: boolean;
  createdAt?: string;
  comments?: { id: string; body: string; createdAt?: string }[];
};
export type AuditComparison = {
  id?: string;
  documentId?: string;
  oldVersionId?: string;
  newVersionId?: string;
  summary?: string;
  truncated?: boolean;
  added?: string[];
  removed?: string[];
  changes?: {
    kind?: string;
    before?: string;
    after?: string;
    description?: string;
    evidence?: EvidenceReference[];
  }[];
  result?: Record<string, unknown>;
  createdAt?: string;
};
export type DueDiligenceAudit = {
  id: string;
  title: string;
  template: string;
  status: string;
  progress?: number;
  readinessScore?: number | null;
  readiness?: {
    score?: number;
    factors?: {
      name?: string;
      label?: string;
      value?: number;
      contribution?: number;
      points?: number;
      maximum?: number;
      explanation?: string;
    }[];
  };
  createdAt?: string;
  updatedAt?: string;
  error?: string | null;
};
export type DueDiligenceResponse = {
  audit: DueDiligenceAudit | null;
  room?: { id: string; name: string; isFrozen: boolean };
  audits?: DueDiligenceAudit[];
  documents?: AuditDocument[];
  checklist?: AuditChecklistItem[];
  findings?: AuditFinding[];
  comparisons?: AuditComparison[];
  processingMode?: "trigger" | "local-worker";
  limits?: {
    documentsTruncated?: boolean;
    maxDocuments?: number;
    findingsLimit?: number;
  };
  reviews?: {
    id: string;
    action?: string;
    reason?: string;
    comment?: string;
    createdAt?: string;
    reviewerId?: string;
    actorId?: string;
    findingId?: string | null;
  }[];
  members?: IntelligenceMember[];
  settings?: {
    externalAiEnabled?: boolean;
    model?: string;
    tokenBudget?: number;
    notifyVersionChanges?: boolean;
    [key: string]: unknown;
  };
};
