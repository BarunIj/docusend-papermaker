/** Internal, tenant-scoped HTTP response contracts. No external viewer data is joined by inferred identity. */
export type IntelligenceMember = {
  id: string;
  name?: string | null;
  email?: string | null;
  userId?: string;
  role?: string;
  user?: { name?: string | null; email?: string | null };
};
export type EngagementFactor = {
  name?: string;
  key?: string;
  label?: string;
  description?: string;
  explanation?: string;
  value?: number | null;
  contribution?: number;
  points?: number;
};
export type InvestorDocument = {
  id?: string;
  documentId?: string;
  name?: string;
  title?: string;
  views?: number;
  completion?: number | null;
  duration?: number;
  durationSeconds?: number | null;
  lastViewedAt?: string | null;
};
export type InvestorTimelineEntry = {
  id?: string;
  type?: string;
  title?: string;
  description?: string;
  documentId?: string | null;
  documentName?: string;
  createdAt?: string;
  viewedAt?: string;
  at?: string;
  duration?: number;
};
export type FollowUp = {
  id: string;
  title: string;
  dueAt?: string | null;
  completed?: boolean;
  completedAt?: string | null;
  assigneeId?: string | null;
};
export type Investor = {
  id: string;
  viewerId?: string;
  displayName?: string | null;
  name?: string | null;
  email?: string | null;
  verified?: boolean;
  stage: string;
  tags?: string[];
  assigneeId?: string | null;
  followUpAt?: string | null;
  score: number | null;
  confidence?: string | number;
  dataCoverage?: number;
  explanations?: string[];
  factors?: EngagementFactor[];
  views?: number;
  repeatVisits?: number;
  totalDuration?: number | null;
  completion?: number | null;
  lastViewedAt?: string | null;
  documents?: InvestorDocument[];
  timeline?: InvestorTimelineEntry[];
  notes?: { id: string; body: string; createdAt?: string; authorId?: string }[];
  followUps?: FollowUp[];
  scoreHistory?: {
    score: number | null;
    createdAt?: string;
    calculatedAt?: string;
  }[];
};
export type DealSummary = {
  id: string;
  title: string;
  description?: string | null;
  dataroomId?: string | null;
  stage: string;
  investorIds?: string[];
  audit?: {
    readinessScore?: number | null;
    status?: string;
    progress?: number;
  } | null;
};
export type IntelligenceInsight = {
  id?: string;
  title?: string;
  summary?: string;
  description?: string;
  body?: string;
  text?: string;
  evidence?: string[];
  evidenceEventIds?: string[];
  suggestedAction?: string;
  investorId?: string;
  emailDraft?: { subject: string; body: string } | string;
};
export type DealIntelligenceResponse = {
  investors: Investor[];
  stages: string[];
  metrics?: Record<string, number | null>;
  documents?: InvestorDocument[];
  trends?: {
    date?: string;
    period?: string;
    score?: number | null;
    views?: number;
    activeInvestors?: number;
  }[];
  insights?: IntelligenceInsight[];
  mostViewedPages?: {
    documentId: string;
    documentName: string;
    pageNumber: number;
    sessions: number;
    activeDurationMs: number | null;
  }[];
  dataroomActivity?: {
    dataroomId: string;
    name: string;
    sessions: number;
    documents: number;
  }[];
  analytics?: {
    available: boolean;
    complete: boolean;
    limitation?: string | null;
    since: string;
    until: string;
  };
  settings?: {
    weights?: Record<string, number>;
    stages?: string[];
    halfLifeDays?: number;
    externalAIEnabled?: boolean;
    reportFrequency?: "manual" | "daily" | "weekly";
    followUpThreshold?: number;
    automation?: {
      enabled: boolean;
      triggers: string[];
      actions: string[];
      scoreThreshold: number;
      readingSeconds: number;
      inactivityDays: number;
      maxNotificationsPerDay: number;
      externalActionsApproved?: boolean;
      webhookId?: string;
    };
    [key: string]: unknown;
  };
  members?: IntelligenceMember[];
  datarooms?: { id: string; name: string }[];
  webhooks?: { id: string; name: string }[];
  deals?: DealSummary[];
  notifications?: {
    id: string;
    title?: string;
    body?: string;
    createdAt?: string;
    readAt?: string | null;
    payload?: {
      report?: IntelligenceReport;
      emailDraft?: { subject: string; body: string };
    };
  }[];
};

export type IntelligenceReport = {
  title: string;
  summary: string;
  generatedAt: string;
  insights?: IntelligenceInsight[];
  investors?: {
    id: string;
    name?: string | null;
    score: number | null;
    confidence?: string;
    sessions: number;
    repeatVisits: number;
    completion: number | null;
    lastViewedAt?: string | null;
  }[];
  emailDraft?: { subject: string; body: string; approvalRequired?: boolean };
  limitations?: string[];
  insightRanking?: "ai-ranked" | "deterministic";
};
