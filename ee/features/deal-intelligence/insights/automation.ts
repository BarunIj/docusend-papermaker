import { eventTime } from "../scoring/engine";
import type { EngagementEvent, EngagementScoreResult } from "../scoring/types";

export const INTELLIGENCE_TRIGGERS = [
  "first_visit",
  "repeat_visit",
  "score_threshold",
  "extended_reading",
  "completed_review",
  "renewed_activity",
  "follow_up_due",
] as const;
export type IntelligenceTrigger = (typeof INTELLIGENCE_TRIGGERS)[number];
export interface IntelligenceAutomationConfig {
  enabled: boolean;
  triggers: string[];
  actions: string[];
  scoreThreshold: number;
  readingSeconds: number;
  inactivityDays: number;
  maxNotificationsPerDay: number;
}
export interface IntelligenceTriggerMatch {
  trigger: IntelligenceTrigger;
  reason: string;
  /** Tenant + investor + this key must form a unique persisted delivery claim. */
  dedupKey: string;
  actions: string[];
}

/** Pure condition evaluator shared with the workflow adapter; no communications are sent. */
export function evaluateIntelligenceTriggers(input: {
  current: EngagementScoreResult;
  previous?: EngagementScoreResult | null;
  events?: EngagementEvent[];
  previousActivityAt?: string | Date | null;
  followUpAt?: string | Date | null;
  now?: Date;
  notifiedToday?: number;
  lastNotifiedAt?: string | Date | null;
  config: IntelligenceAutomationConfig;
}): { matches: IntelligenceTriggerMatch[]; suppressed?: string } {
  const { config, current, previous } = input;
  if (!config.enabled)
    return { matches: [], suppressed: "Automation disabled" };
  if (
    !Number.isFinite(config.scoreThreshold) ||
    config.scoreThreshold < 0 ||
    config.scoreThreshold > 100 ||
    !Number.isFinite(config.readingSeconds) ||
    config.readingSeconds <= 0 ||
    !Number.isFinite(config.inactivityDays) ||
    config.inactivityDays <= 0 ||
    !Number.isInteger(config.maxNotificationsPerDay) ||
    config.maxNotificationsPerDay < 1
  )
    throw new Error("Invalid automation configuration");
  if ((input.notifiedToday ?? 0) >= config.maxNotificationsPerDay)
    return { matches: [], suppressed: "Daily notification limit reached" };
  const now = (input.now ?? new Date()).getTime();
  if (!Number.isFinite(now)) throw new Error("Invalid automation time");
  const lastNotified = input.lastNotifiedAt
    ? new Date(input.lastNotifiedAt).getTime()
    : 0;
  if (lastNotified > now - 3_600_000)
    return { matches: [], suppressed: "Notification cooldown active" };
  const matches: IntelligenceTriggerMatch[] = [];
  const actions = [...new Set(config.actions)].filter((action) =>
    [
      "notification",
      "follow_up",
      "email_draft",
      "email_notification",
      "authorized_webhook",
    ].includes(action),
  );
  if (!actions.length)
    return { matches: [], suppressed: "No supported actions configured" };
  const latest = current.metrics.latestActivityAt
    ? new Date(current.metrics.latestActivityAt).getTime()
    : null;
  const previousLatest = input.previousActivityAt
    ? new Date(input.previousActivityAt).getTime()
    : previous?.metrics.latestActivityAt
      ? new Date(previous.metrics.latestActivityAt).getTime()
      : null;
  const recent = latest !== null && latest <= now && latest >= now - 86_400_000;
  const add = (trigger: IntelligenceTrigger, reason: string, key: string) => {
    if (config.triggers.includes(trigger))
      matches.push({ trigger, reason, dedupKey: `${trigger}:${key}`, actions });
  };
  const due = input.followUpAt ? new Date(input.followUpAt).getTime() : null;
  if (due !== null && Number.isFinite(due) && due <= now)
    add(
      "follow_up_due",
      "A configured follow-up reminder is due.",
      new Date(due).toISOString(),
    );
  const documentVisits = (input.events ?? [])
    .filter((event) => event.kind === "session" && event.documentId)
    .sort((a, b) => eventTime(a) - eventTime(b));
  const firstDocumentVisit = documentVisits[0];
  const latestDocumentVisit = documentVisits.at(-1);
  if (
    firstDocumentVisit &&
    eventTime(firstDocumentVisit) >= now - 86_400_000 &&
    !previous?.metrics.documentsViewed
  ) {
    add("first_visit", "First observed document visit.", "first-document");
  }
  if (
    recent &&
    previous &&
    latestDocumentVisit &&
    previousLatest !== null &&
    eventTime(latestDocumentVisit) > previousLatest &&
    documentVisits.some(
      (visit) =>
        visit.documentId === latestDocumentVisit.documentId &&
        visit.sessionId !== latestDocumentVisit.sessionId,
    )
  ) {
    add(
      "repeat_visit",
      "A document was revisited in a separate session.",
      `${latestDocumentVisit.documentId}:${latestDocumentVisit.sessionId}`,
    );
  }
  if (
    recent &&
    previous?.score !== null &&
    previous?.score !== undefined &&
    current.score !== null &&
    previous.score < config.scoreThreshold &&
    current.score >= config.scoreThreshold
  )
    add(
      "score_threshold",
      `Engagement score crossed ${config.scoreThreshold}.`,
      `${config.scoreThreshold}:${current.metrics.latestActivityAt}`,
    );
  const reviewed =
    current.metrics.completionPercentage === 100 &&
    current.metrics.documentsViewed > 0 &&
    current.metrics.completionDocumentsObserved ===
      current.metrics.documentsViewed;
  if (recent && reviewed && previous?.metrics.completionPercentage !== 100)
    add(
      "completed_review",
      "All documents with recorded visits reached 100% current-version completion.",
      String(current.metrics.latestActivityAt),
    );
  if (
    recent &&
    previousLatest !== null &&
    latest !== null &&
    latest > previousLatest &&
    latest - previousLatest >= config.inactivityDays * 86_400_000
  )
    add(
      "renewed_activity",
      `Activity returned after at least ${config.inactivityDays} days of inactivity.`,
      String(latest),
    );
  // Callers pass the already-scoped/filtered events returned by filterEngagementEvents.
  const sessions = new Map<
    string,
    { duration: number; latest: number; ids: Set<string> }
  >();
  for (const event of input.events ?? []) {
    if (
      event.kind !== "page" ||
      event.isBot ||
      !Number.isFinite(event.activeDurationMs) ||
      (event.activeDurationMs ?? 0) < 0 ||
      (event.activeDurationMs ?? 0) > 1_800_000
    )
      continue;
    const time = eventTime(event);
    if (!Number.isFinite(time) || time > now || time < now - 86_400_000)
      continue;
    const session = sessions.get(event.sessionId) ?? {
      duration: 0,
      latest: 0,
      ids: new Set<string>(),
    };
    if (session.ids.has(event.id)) continue;
    session.ids.add(event.id);
    session.duration += event.activeDurationMs ?? 0;
    session.latest = Math.max(session.latest, time);
    sessions.set(event.sessionId, session);
  }
  for (const [sessionId, session] of sessions) {
    if (session.duration >= config.readingSeconds * 1000)
      add(
        "extended_reading",
        `One session recorded at least ${config.readingSeconds} active reading seconds.`,
        sessionId,
      );
  }
  return {
    matches: matches.slice(
      0,
      Math.max(0, config.maxNotificationsPerDay - (input.notifiedToday ?? 0)),
    ),
  };
}
