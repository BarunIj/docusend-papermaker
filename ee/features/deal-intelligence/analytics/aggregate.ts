import {
  MAX_PAGE_SESSION_DURATION_MS,
  eventTime,
  filterEngagementEvents,
  isCurrentPage,
} from "../scoring/engine";
import type {
  DocumentContext,
  EngagementEvent,
  EngagementScoreResult,
  ScoringPreferences,
} from "../scoring/types";

export interface InvestorAnalyticsProfile {
  id: string;
  email: string;
  name?: string | null;
  verified: boolean;
  score: EngagementScoreResult;
  followUpStatus?: string | null;
  lastContactedAt?: string | Date | null;
}

export interface WorkspaceAnalytics {
  identifiedViewers: number;
  verifiedViewers: number;
  activeInvestors: number;
  highEngagementViewers: number;
  recentlyEngagedViewers: number;
  followUpCandidates: number;
  totalSessions: number;
  anonymousSessions: number;
  averageCompletionPercentage: number | null;
  engagementDistribution: { label: string; count: number }[];
  mostViewedDocuments: {
    documentId: string;
    name: string;
    sessions: number;
    activeDurationMs: number | null;
  }[];
  mostViewedPages: {
    documentId: string;
    pageNumber: number;
    sessions: number;
    activeDurationMs: number | null;
  }[];
  dataroomActivity: {
    dataroomId: string;
    sessions: number;
    documents: number;
  }[];
  activityTrend: {
    date: string;
    sessions: number;
    identifiedViewers: number;
  }[];
}

/** Profiles are already resolved from explicit identifiers, never IP or browser fingerprints. */
export function buildWorkspaceAnalytics(input: {
  teamId: string;
  profiles: InvestorAnalyticsProfile[];
  events: EngagementEvent[];
  documents: DocumentContext[];
  identifiedSessionIds?: Set<string>;
  /** Map verified sessions to an internal profile key so repeat sessions aren't counted as additional viewers. */
  identifiedSessionOwners?: ReadonlyMap<string, string>;
  now?: Date;
  preferences?: Partial<ScoringPreferences>;
}): WorkspaceAnalytics {
  const now = input.now ?? new Date();
  const { events } = filterEngagementEvents({
    ...input,
    preferences: input.preferences,
  });
  const sinceWeek = now.getTime() - 7 * 86_400_000;
  const highThreshold = input.preferences?.highEngagementThreshold ?? 65;
  const followThreshold = input.preferences?.followUpThreshold ?? 45;
  const profiles = [
    ...new Map(input.profiles.map((profile) => [profile.id, profile])).values(),
  ];
  const latestTime = (profile: InvestorAnalyticsProfile) =>
    profile.score.metrics.latestActivityAt
      ? new Date(profile.score.metrics.latestActivityAt).getTime()
      : 0;
  const completions = profiles
    .map((p) => p.score.metrics.completionPercentage)
    .filter((v): v is number => v !== null);
  const documents = new Map(input.documents.map((d) => [d.id, d]));
  const documentStats = new Map<string, Set<string>>();
  const pageStats = new Map<
    string,
    {
      documentId: string;
      pageNumber: number;
      sessions: Set<string>;
      durations: Map<string, number>;
    }
  >();
  const roomStats = new Map<
    string,
    { sessions: Set<string>; documents: Set<string> }
  >();
  const trend = new Map<string, Set<string>>();
  const sessions = new Set<string>();
  const anonymous = new Set<string>();
  for (const event of events) {
    if (event.kind === "download") continue;
    sessions.add(event.sessionId);
    if (
      !input.identifiedSessionOwners?.has(event.sessionId) &&
      !input.identifiedSessionIds?.has(event.sessionId)
    )
      anonymous.add(event.sessionId);
    const date = new Date(eventTime(event)).toISOString().slice(0, 10);
    const daySessions = trend.get(date) ?? new Set<string>();
    daySessions.add(event.sessionId);
    trend.set(date, daySessions);
    if (event.documentId) {
      const documentSessions =
        documentStats.get(event.documentId) ?? new Set<string>();
      documentSessions.add(event.sessionId);
      documentStats.set(event.documentId, documentSessions);
      if (isCurrentPage(event, documents.get(event.documentId))) {
        const pageNumber = event.pageNumber!;
        const key = JSON.stringify([event.documentId, pageNumber]);
        const stats = pageStats.get(key) ?? {
          documentId: event.documentId,
          pageNumber,
          sessions: new Set<string>(),
          durations: new Map<string, number>(),
        };
        stats.sessions.add(event.sessionId);
        if (event.activeDurationMs !== undefined) {
          const duration =
            (stats.durations.get(event.sessionId) ?? 0) +
            event.activeDurationMs;
          stats.durations.set(
            event.sessionId,
            Math.min(duration, MAX_PAGE_SESSION_DURATION_MS),
          );
        }
        pageStats.set(key, stats);
      }
    }
    if (event.dataroomId) {
      const stats = roomStats.get(event.dataroomId) ?? {
        sessions: new Set<string>(),
        documents: new Set<string>(),
      };
      stats.sessions.add(event.sessionId);
      if (event.documentId) stats.documents.add(event.documentId);
      roomStats.set(event.dataroomId, stats);
    }
  }
  const documentDurations = new Map<string, number>();
  const pages = [...pageStats.values()].map((page) => {
    const activeDurationMs = page.durations.size
      ? [...page.durations.values()].reduce(
          (total, duration) => total + duration,
          0,
        )
      : null;
    if (activeDurationMs !== null) {
      documentDurations.set(
        page.documentId,
        (documentDurations.get(page.documentId) ?? 0) + activeDurationMs,
      );
    }
    return {
      documentId: page.documentId,
      pageNumber: page.pageNumber,
      sessions: page.sessions.size,
      activeDurationMs,
    };
  });
  const distribution = [
    {
      label: "Insufficient data",
      count: profiles.filter((p) => p.score.score === null).length,
    },
    {
      label: "0–24",
      count: profiles.filter(
        (p) => p.score.score !== null && p.score.score < 25,
      ).length,
    },
    {
      label: "25–49",
      count: profiles.filter(
        (p) =>
          p.score.score !== null && p.score.score >= 25 && p.score.score < 50,
      ).length,
    },
    {
      label: "50–74",
      count: profiles.filter(
        (p) =>
          p.score.score !== null && p.score.score >= 50 && p.score.score < 75,
      ).length,
    },
    {
      label: "75–100",
      count: profiles.filter(
        (p) => p.score.score !== null && p.score.score >= 75,
      ).length,
    },
  ];
  return {
    identifiedViewers: profiles.length,
    verifiedViewers: profiles.filter((p) => p.verified).length,
    activeInvestors: profiles.filter((p) => latestTime(p) >= sinceWeek).length,
    highEngagementViewers: profiles.filter(
      (p) => (p.score.score ?? -1) >= highThreshold,
    ).length,
    recentlyEngagedViewers: profiles.filter(
      (p) => latestTime(p) >= now.getTime() - 86_400_000,
    ).length,
    followUpCandidates: profiles.filter(
      (p) =>
        (p.score.score ?? -1) >= followThreshold &&
        latestTime(p) >= sinceWeek &&
        p.followUpStatus !== "COMPLETED" &&
        (!p.lastContactedAt ||
          new Date(p.lastContactedAt).getTime() < latestTime(p)),
    ).length,
    totalSessions: sessions.size,
    anonymousSessions: anonymous.size,
    averageCompletionPercentage: completions.length
      ? Math.round(completions.reduce((a, b) => a + b, 0) / completions.length)
      : null,
    engagementDistribution: distribution,
    mostViewedDocuments: [...documentStats]
      .map(([id, visits]) => ({
        documentId: id,
        name: documents.get(id)?.name ?? "Untitled document",
        sessions: visits.size,
        activeDurationMs: documentDurations.get(id) ?? null,
      }))
      .sort(
        (a, b) =>
          b.sessions - a.sessions || a.documentId.localeCompare(b.documentId),
      )
      .slice(0, 20),
    mostViewedPages: pages
      .sort(
        (a, b) =>
          b.sessions - a.sessions ||
          (b.activeDurationMs ?? 0) - (a.activeDurationMs ?? 0) ||
          a.documentId.localeCompare(b.documentId) ||
          a.pageNumber - b.pageNumber,
      )
      .slice(0, 20),
    dataroomActivity: [...roomStats].map(([id, s]) => ({
      dataroomId: id,
      sessions: s.sessions.size,
      documents: s.documents.size,
    })),
    activityTrend: [...trend]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, sessions]) => ({
        date,
        sessions: sessions.size,
        identifiedViewers: new Set(
          [...sessions].flatMap((id) => {
            const owner = input.identifiedSessionOwners?.get(id);
            return owner ? [owner] : [];
          }),
        ).size,
      })),
  };
}
