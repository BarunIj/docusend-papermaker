import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const INVESTOR_PERSONA_MATCHER_FEATURE_ID = "R35-F47" as const;
export const INVESTOR_PERSONA_MATCHER_EVENT_TYPE =
  "com.signet.r35.investor_acquirer_persona_thesis_matcher.v1" as const;
export const INVESTOR_PERSONA_MATCHER_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/investor-persona-matcher" as const;

export const INVESTOR_PERSONA_STATUSES = [
  "MATCHED",
  "GDPR_OPTED_OUT",
  "SEEDED",
  "DEGRADED",
] as const;

export type InvestorPersonaStatus = (typeof INVESTOR_PERSONA_STATUSES)[number];

export const INVESTOR_PERSONAS = [
  "STRATEGIC_ACQUIRER",
  "FINANCIAL_SPONSOR",
  "GROWTH_EQUITY",
  "VENTURE_CAPITAL",
  "CORPORATE_VC",
  "ANGEL_SYNDICATE",
  "OPTED_OUT",
  "UNKNOWN",
] as const;

export type InvestorPersona = (typeof INVESTOR_PERSONAS)[number];

export interface BehavioralSignals {
  /** Number of document views inside the data room */
  pageViews?: number;
  /** Total dwell time in seconds across reviewed sections */
  dwellSeconds?: number;
  /** Key sections viewed (e.g. "financials", "cap-table", "ip", "synergies") */
  sectionsViewed?: string[];
  /** Number of downloads performed */
  downloads?: number;
  /** Whether Q&A or diligence questions were submitted */
  submittedQuestions?: boolean;
  /** Optional explicit thesis keywords observed */
  thesisKeywords?: string[];
}

export interface InvestorPersonaPayload {
  behavioralSignals: BehavioralSignals | null;
  matchedKeywords: string[];
  clusterWeights: Record<string, number>;
  trackingEnabled: boolean;
  gdprOptOutReason?: string | null;
  degradedReason?: string | null;
  notes?: string | null;
}

export interface InvestorPersonaMatchRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  inviteDomain: string;
  inferredPersona: string;
  thesisScore: number;
  gdprOptOut: boolean;
  status: InvestorPersonaStatus;
  version: number;
  auditChecksum: string;
  payloadJson: InvestorPersonaPayload;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateInvestorPersonaMatchInput {
  teamId: string;
  idempotencyKey: string;
  inviteDomain: string;
  gdprOptOut?: boolean;
  gdprOptOutReason?: string | null;
  behavioralSignals?: BehavioralSignals;
  notes?: string | null;
  status?: InvestorPersonaStatus;
}

export interface UpdateInvestorPersonaMatchInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  status?: InvestorPersonaStatus;
  gdprOptOut?: boolean;
  gdprOptOutReason?: string | null;
  behavioralSignals?: BehavioralSignals;
  notes?: string | null;
}

export interface ListInvestorPersonaMatchesInput {
  teamId: string;
  inviteDomain?: string;
  status?: InvestorPersonaStatus;
  limit?: number;
}

export interface DeleteInvestorPersonaMatchInput {
  teamId: string;
  id: string;
}

export interface PersonaClusterResult {
  inferredPersona: InvestorPersona;
  thesisScore: number;
  status: InvestorPersonaStatus;
  matchedKeywords: string[];
  clusterWeights: Record<string, number>;
  trackingEnabled: boolean;
  sanitizedSignals: BehavioralSignals | null;
}

export interface InvestorPersonaMutationResult<T = InvestorPersonaMatchRecord> {
  record: T;
  idempotentReplay: boolean;
  degraded: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
}

export interface InvestorPersonaDeleteResult {
  id: string;
  teamId: string;
  deleted: boolean;
  event: CloudEventEnvelope<Record<string, unknown>>;
}
