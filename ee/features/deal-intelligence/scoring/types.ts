/** Normalized analytics inputs. Durations are milliseconds, as in page_views__v3. */
export interface EngagementEvent {
  id: string;
  teamId: string;
  sessionId: string;
  documentId?: string | null;
  dataroomId?: string | null;
  occurredAt: string | number | Date;
  kind: "session" | "page" | "download" | "room";
  pageNumber?: number;
  versionNumber?: number;
  activeDurationMs?: number;
  isBot?: boolean;
  userAgent?: string | null;
  /** Downloads contribute only when the existing authorization layer approved them. */
  authorizedDownload?: boolean;
}

export interface DocumentContext {
  id: string;
  name?: string;
  pageCount?: number | null;
  /** Current version; old-version pages never inflate current completion. */
  versionNumber?: number;
  importantPages?: number[];
}

export type EngagementSignal =
  | "views"
  | "repeatVisits"
  | "activeReading"
  | "completion"
  | "importantSections"
  | "exploration"
  | "recency"
  | "downloads";

export interface ScoringPreferences {
  weights: Record<EngagementSignal, number>;
  halfLifeDays: number;
  expectedSecondsPerPage: number;
  highEngagementThreshold: number;
  followUpThreshold: number;
  targetSessions: number;
  targetDocuments: number;
  lookbackDays: number;
}

export interface ScoreFactor {
  key: EngagementSignal;
  label: string;
  value: number | null;
  weight: number;
  /** Points before the global, visible time-decay multiplier. */
  points: number;
  explanation: string;
  evidenceEventIds: string[];
}

export interface EngagementMetrics {
  sessions: number;
  repeatVisits: number;
  documentsViewed: number;
  dataroomsExplored: number;
  activeDurationMs: number | null;
  /** Mean completion across the documents with observed current-version telemetry. */
  completionPercentage: number | null;
  /** Optional to keep snapshots created before this field readable. */
  completionDocumentsObserved?: number;
  authorizedDownloads: number;
  firstActivityAt: string | null;
  latestActivityAt: string | null;
  decayMultiplier: number;
  acceptedEvents: number;
}

export interface EngagementScoreResult {
  score: number | null;
  confidence: "insufficient" | "partial" | "reliable";
  /** Proportion of configured signal weight supported by observed data. */
  dataCoverage: number;
  factors: ScoreFactor[];
  metrics: EngagementMetrics;
  exclusions: {
    duplicate: number;
    bot: number;
    abnormal: number;
    outOfScope: number;
    outsideWindow: number;
  };
  explanation: string[];
}

export interface ScoreInput {
  teamId: string;
  events: EngagementEvent[];
  documents: DocumentContext[];
  now?: Date;
  preferences?: Partial<Omit<ScoringPreferences, "weights">> & {
    weights?: Partial<ScoringPreferences["weights"]>;
  };
  /** A partial/truncated analytics response must never be represented as complete. */
  analyticsComplete?: boolean;
}
