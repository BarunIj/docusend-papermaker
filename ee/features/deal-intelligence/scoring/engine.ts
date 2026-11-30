import type {
  DocumentContext,
  EngagementEvent,
  EngagementScoreResult,
  EngagementSignal,
  ScoreFactor,
  ScoreInput,
  ScoringPreferences,
} from "./types";

export const DEFAULT_SCORING_PREFERENCES: ScoringPreferences = {
  weights: {
    views: 10,
    repeatVisits: 15,
    activeReading: 20,
    completion: 20,
    importantSections: 10,
    exploration: 10,
    recency: 10,
    downloads: 5,
  },
  halfLifeDays: 14,
  expectedSecondsPerPage: 45,
  highEngagementThreshold: 65,
  followUpThreshold: 45,
  targetSessions: 8,
  targetDocuments: 5,
  lookbackDays: 90,
};

const DAY = 86_400_000;
export const MAX_PAGE_SESSION_DURATION_MS = 600_000;
const SIGNAL_LABELS: Record<EngagementSignal, string> = {
  views: "Viewing sessions",
  repeatVisits: "Repeat visits",
  activeReading: "Active reading",
  completion: "Document completion",
  importantSections: "Important sections",
  exploration: "Document exploration",
  recency: "Recent activity",
  downloads: "Authorized downloads",
};
const BOT =
  /bot\b|crawler|spider|headless|preview|slackbot|facebookexternalhit|bingpreview|curl\/|wget\//i;
const clamp = (n: number, min = 0, max = 1) => Math.max(min, Math.min(max, n));
const round = (n: number, precision = 2) =>
  Math.round(n * 10 ** precision) / 10 ** precision;
export const eventTime = (event: EngagementEvent): number =>
  new Date(event.occurredAt).getTime();

/** Validate rather than silently accepting negative/NaN workspace scoring settings. */
export function resolveScoringPreferences(
  input?: ScoreInput["preferences"],
): ScoringPreferences {
  for (const key of Object.keys(input?.weights ?? {})) {
    if (!Object.hasOwn(DEFAULT_SCORING_PREFERENCES.weights, key))
      throw new Error(`Unknown scoring weight: ${key}`);
  }
  const result = {
    ...DEFAULT_SCORING_PREFERENCES,
    ...input,
    weights: { ...DEFAULT_SCORING_PREFERENCES.weights, ...input?.weights },
  };
  for (const [key, value] of Object.entries(result.weights)) {
    if (!Number.isFinite(value) || value < 0 || value > 100)
      throw new Error(`Invalid scoring weight: ${key}`);
  }
  if (Object.values(result.weights).reduce((sum, v) => sum + v, 0) <= 0)
    throw new Error("At least one scoring weight must be positive");
  for (const key of [
    "halfLifeDays",
    "expectedSecondsPerPage",
    "targetSessions",
    "targetDocuments",
    "lookbackDays",
  ] as const) {
    if (!Number.isFinite(result[key]) || result[key] <= 0 || result[key] > 3650)
      throw new Error(`Invalid scoring setting: ${key}`);
  }
  for (const key of ["highEngagementThreshold", "followUpThreshold"] as const) {
    if (!Number.isFinite(result[key]) || result[key] < 0 || result[key] > 100)
      throw new Error(`Invalid scoring threshold: ${key}`);
  }
  return result;
}

export interface FilteredEngagement {
  events: EngagementEvent[];
  exclusions: EngagementScoreResult["exclusions"];
}

/** Defense in depth: callers must already authorize the document and team scope. */
export function filterEngagementEvents(input: ScoreInput): FilteredEngagement {
  const now = (input.now ?? new Date()).getTime();
  if (!Number.isFinite(now)) throw new Error("Invalid scoring time");
  const preferences = resolveScoringPreferences(input.preferences);
  const allowedDocuments = new Set(input.documents.map((d) => d.id));
  const ids = new Set<string>();
  const fingerprints = new Set<string>();
  const exclusions = {
    duplicate: 0,
    bot: 0,
    abnormal: 0,
    outOfScope: 0,
    outsideWindow: 0,
  };
  const eligible: EngagementEvent[] = [];
  for (const event of input.events) {
    if (
      event.teamId !== input.teamId ||
      (event.documentId && !allowedDocuments.has(event.documentId))
    ) {
      exclusions.outOfScope++;
      continue;
    }
    const time = eventTime(event);
    if (
      !event.id ||
      !event.sessionId ||
      !Number.isFinite(time) ||
      (event.kind === "download" && event.authorizedDownload !== true) ||
      (event.kind === "page" &&
        (!event.documentId ||
          !Number.isInteger(event.pageNumber) ||
          (event.pageNumber ?? 0) < 1)) ||
      (event.activeDurationMs !== undefined &&
        (!Number.isFinite(event.activeDurationMs) ||
          event.activeDurationMs < 0 ||
          event.activeDurationMs > 1_800_000))
    ) {
      exclusions.abnormal++;
      continue;
    }
    if (time > now || time < now - preferences.lookbackDays * DAY) {
      exclusions.outsideWindow++;
      continue;
    }
    eligible.push(event);
  }
  const botSessions = new Set(
    eligible
      .filter((event) => event.isBot || BOT.test(event.userAgent ?? ""))
      .map((event) => event.sessionId),
  );
  const candidates: EngagementEvent[] = [];
  for (const event of eligible) {
    if (botSessions.has(event.sessionId)) {
      exclusions.bot++;
      continue;
    }
    const fingerprint = JSON.stringify([
      event.sessionId,
      event.documentId ?? "",
      event.dataroomId ?? "",
      event.kind,
      eventTime(event),
      event.pageNumber ?? 0,
      event.versionNumber ?? 0,
      event.activeDurationMs ?? null,
    ]);
    if (ids.has(event.id) || fingerprints.has(fingerprint)) {
      exclusions.duplicate++;
      continue;
    }
    ids.add(event.id);
    fingerprints.add(fingerprint);
    candidates.push(event);
  }
  // More than 120 distinct page updates per minute in a session is not normal reading.
  const burstCounts = new Map<string, number>();
  for (const event of candidates) {
    if (event.kind !== "page") continue;
    const key = `${event.sessionId}:${Math.floor(eventTime(event) / 60_000)}`;
    burstCounts.set(key, (burstCounts.get(key) ?? 0) + 1);
  }
  const abnormalSessions = new Set(
    [...burstCounts]
      .filter(([, count]) => count > 120)
      .map(([key]) => key.slice(0, key.lastIndexOf(":"))),
  );
  const events = candidates
    .filter((event) => {
      if (abnormalSessions.has(event.sessionId)) {
        exclusions.abnormal++;
        return false;
      }
      return true;
    })
    .sort((a, b) => eventTime(a) - eventTime(b) || a.id.localeCompare(b.id));
  return { events, exclusions };
}

/** A reproducible behavioral score, never a prediction of investment intention. */
export function scoreEngagement(input: ScoreInput): EngagementScoreResult {
  const now = (input.now ?? new Date()).getTime();
  const p = resolveScoringPreferences(input.preferences);
  const { events, exclusions } = filterEngagementEvents(input);
  const docs = new Map(
    input.documents.map((document) => [document.id, document]),
  );
  const sessions = new Set(events.map((e) => e.sessionId));
  const documentsViewed = new Set(
    events.filter((e) => e.documentId).map((e) => e.documentId!),
  );
  const rooms = new Set(
    events.filter((e) => e.dataroomId).map((e) => e.dataroomId!),
  );
  const pageEvents = events.filter(
    (event) =>
      isCurrentPage(event, docs.get(event.documentId ?? "")) &&
      event.activeDurationMs !== undefined,
  );
  const pagesByDocument = new Map<string, Set<number>>();
  const observedDocuments = new Set<string>();
  const activeByPage = new Map<
    string,
    { documentId: string; duration: number }
  >();
  for (const event of pageEvents) {
    const documentId = event.documentId!;
    observedDocuments.add(documentId);
    // A zero-duration heartbeat does not prove a page was read.
    if ((event.activeDurationMs ?? 0) >= 1_000) {
      const pages = pagesByDocument.get(documentId) ?? new Set<number>();
      pages.add(event.pageNumber!);
      pagesByDocument.set(documentId, pages);
    }
    const key = JSON.stringify([event.sessionId, documentId, event.pageNumber]);
    const duration = Math.min(
      MAX_PAGE_SESSION_DURATION_MS,
      (activeByPage.get(key)?.duration ?? 0) + (event.activeDurationMs ?? 0),
    );
    activeByPage.set(key, { documentId, duration });
  }
  const pageDurations = [...activeByPage.values()];
  const activeDurationMs = pageEvents.length
    ? pageDurations.reduce((total, page) => total + page.duration, 0)
    : null;
  const knownDocs = [...documentsViewed]
    .map((id) => docs.get(id)!)
    .filter((d) => Number.isInteger(d.pageCount) && (d.pageCount ?? 0) > 0);
  const observedDocs = knownDocs.filter((document) =>
    observedDocuments.has(document.id),
  );
  const completion = observedDocs.length
    ? observedDocs.reduce(
        (sum, document) =>
          sum +
          clamp(
            (pagesByDocument.get(document.id)?.size ?? 0) / document.pageCount!,
          ),
        0,
      ) / observedDocs.length
    : null;
  const completionCoverage = documentsViewed.size
    ? observedDocs.length / documentsViewed.size
    : 0;
  const completionPercentage =
    completion === null
      ? null
      : completion === 1
        ? 100
        : Math.min(99.99, round(completion * 100));
  const important = knownDocs.flatMap((d) =>
    [...new Set(d.importantPages ?? [])]
      .filter((n) => Number.isInteger(n) && n > 0 && n <= d.pageCount!)
      .map((n) => ({ documentId: d.id, page: n })),
  );
  const observedImportant = important.filter((page) =>
    observedDocuments.has(page.documentId),
  );
  const importantRatio = observedImportant.length
    ? observedImportant.filter((p) =>
        pagesByDocument.get(p.documentId)?.has(p.page),
      ).length / important.length
    : null;
  const expectedDuration = knownDocs.reduce(
    (total, d) => total + d.pageCount! * p.expectedSecondsPerPage * 1000,
    0,
  );
  const knownDocumentIds = new Set(knownDocs.map((document) => document.id));
  const measuredDuration = pageDurations
    .filter((page) => knownDocumentIds.has(page.documentId))
    .reduce((total, page) => total + page.duration, 0);
  const activeRatio =
    observedDocs.length && expectedDuration > 0
      ? clamp(measuredDuration / expectedDuration)
      : null;
  const downloads = events.filter(
    (e) => e.kind === "download" && e.authorizedDownload === true,
  );
  const latest = events.at(-1);
  const latestMs = latest ? Math.min(now, eventTime(latest)) : null;
  const daysSinceActivity =
    latestMs !== null ? Math.max(0, (now - latestMs) / DAY) : null;
  const decayMultiplier =
    daysSinceActivity !== null ? 2 ** (-daysSinceActivity / p.halfLifeDays) : 0;
  const repeats = Math.max(0, sessions.size - 1);
  const values: Record<EngagementSignal, number | null> = {
    views: events.length
      ? clamp(Math.log1p(sessions.size) / Math.log1p(p.targetSessions))
      : null,
    repeatVisits: events.length ? clamp(repeats / 3) : null,
    activeReading: activeRatio,
    completion: completion === null ? null : completion * completionCoverage,
    importantSections: importantRatio,
    exploration: events.length
      ? clamp(documentsViewed.size / p.targetDocuments)
      : null,
    recency: events.length ? 1 : null,
    downloads: events.length ? clamp(downloads.length / 2) : null,
  };
  const explanations: Record<EngagementSignal, string> = {
    views: `${sessions.size} distinct viewing sessions. Returns diminish at ${p.targetSessions} sessions.`,
    repeatVisits: `${repeats} return sessions after the first observed session.`,
    activeReading:
      activeRatio === null
        ? "Active reading score unavailable without page durations and document length."
        : `${Math.round(measuredDuration / 1000)} active seconds on documents with known length, normalized to ${p.expectedSecondsPerPage} seconds per page.`,
    completion:
      completion === null
        ? "Completion unavailable without current-version page durations and page counts."
        : `${completionPercentage}% mean completion across ${observedDocs.length} of ${documentsViewed.size} viewed documents. Pages need at least one active second.`,
    importantSections:
      importantRatio === null
        ? "No configured important pages had measurable telemetry."
        : `${Math.round(importantRatio * 100)}% of configured important pages received active reading. Telemetry covered ${observedImportant.length} of ${important.length} configured pages' documents.`,
    exploration: `${documentsViewed.size} documents and ${rooms.size} data rooms explored.`,
    recency:
      daysSinceActivity === null
        ? "No valid activity available."
        : `Latest activity ${round(daysSinceActivity, 1)} days ago. All factors decay with a ${p.halfLifeDays}-day half-life.`,
    downloads: `${downloads.length} explicitly authorized downloads observed.`,
  };
  const totalWeight = Object.values(p.weights).reduce((a, b) => a + b, 0);
  const factors: ScoreFactor[] = (
    Object.keys(p.weights) as EngagementSignal[]
  ).map((key) => ({
    key,
    label: SIGNAL_LABELS[key],
    value: values[key] === null ? null : round(values[key]!),
    weight: p.weights[key],
    points:
      values[key] === null
        ? 0
        : round(((values[key]! * p.weights[key]) / totalWeight) * 100),
    explanation: explanations[key],
    evidenceEventIds: (key === "activeReading" ||
    key === "completion" ||
    key === "importantSections"
      ? pageEvents
      : key === "downloads"
        ? downloads
        : events
    )
      .slice(-20)
      .map((e) => e.id),
  }));
  const availableWeight = factors.reduce((sum, factor) => {
    if (factor.value === null) return sum;
    if (factor.key === "completion" || factor.key === "activeReading")
      return sum + factor.weight * completionCoverage;
    if (factor.key === "importantSections")
      return (
        sum + factor.weight * (observedImportant.length / important.length)
      );
    return sum + factor.weight;
  }, 0);
  const dataCoverage = round(availableWeight / totalWeight);
  // Missing signals contribute no points; never reweight sparse data upward.
  const score = events.length
    ? Math.round(
        clamp(
          factors.reduce((sum, f) => sum + f.points, 0) * decayMultiplier,
          0,
          100,
        ),
      )
    : null;
  const missingPageSignals =
    documentsViewed.size > 0 &&
    completionCoverage < 1 &&
    p.weights.completion + p.weights.activeReading > 0;
  const confidence = !events.length
    ? "insufficient"
    : input.analyticsComplete === false ||
        missingPageSignals ||
        dataCoverage < 0.7 ||
        sessions.size < 2
      ? "partial"
      : "reliable";
  return {
    score,
    confidence,
    dataCoverage,
    factors,
    metrics: {
      sessions: sessions.size,
      repeatVisits: repeats,
      documentsViewed: documentsViewed.size,
      dataroomsExplored: rooms.size,
      activeDurationMs,
      completionPercentage,
      completionDocumentsObserved: observedDocs.length,
      authorizedDownloads: downloads.length,
      firstActivityAt: events[0]
        ? new Date(eventTime(events[0])).toISOString()
        : null,
      latestActivityAt:
        latestMs === null ? null : new Date(latestMs).toISOString(),
      decayMultiplier: round(decayMultiplier, 4),
      acceptedEvents: events.length,
    },
    exclusions,
    explanation: [
      "Engagement measures observed behavior. It does not establish investment intent.",
      ...(confidence !== "reliable"
        ? [
            "Analytics are incomplete or sparse. Review the displayed coverage and source evidence when interpreting this score.",
          ]
        : []),
      ...(input.analyticsComplete === false
        ? ["The analytics provider response was unavailable or truncated."]
        : []),
      `Time decay multiplier: ${round(decayMultiplier, 4)}.`,
    ],
  };
}

export function isCurrentPage(
  event: EngagementEvent,
  document?: DocumentContext,
): boolean {
  if (
    event.kind !== "page" ||
    !document ||
    !Number.isInteger(event.pageNumber) ||
    event.pageNumber! < 1
  )
    return false;
  if (
    document.versionNumber === undefined ||
    event.versionNumber !== document.versionNumber
  )
    return false;
  return !document.pageCount || event.pageNumber! <= document.pageCount;
}
