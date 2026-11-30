import assert from "node:assert/strict";
import { test } from "node:test";

import { buildWorkspaceAnalytics } from "../analytics/aggregate";
import { fetchScopedPageEvents } from "../analytics/tinybird";
import {
  type IntelligenceAutomationConfig,
  evaluateIntelligenceTriggers,
} from "../insights/automation";
import {
  buildEngagementSummary,
  buildFollowUpDraft,
  buildWorkspaceReport,
  compareEngagementScores,
  rankEvidenceInsights,
} from "../insights/reports";
import {
  filterEngagementEvents,
  resolveScoringPreferences,
  scoreEngagement,
} from "../scoring/engine";
import type { DocumentContext, EngagementEvent } from "../scoring/types";

const now = new Date("2026-11-30T12:00:00.000Z");
const docs: DocumentContext[] = [
  {
    id: "document-1",
    name: "Pitch deck",
    pageCount: 2,
    versionNumber: 2,
    importantPages: [2],
  },
];
const session = (extra: Partial<EngagementEvent> = {}): EngagementEvent => ({
  id: "session-1",
  teamId: "team-1",
  sessionId: "view-1",
  documentId: "document-1",
  occurredAt: now,
  kind: "session",
  ...extra,
});
const page = (extra: Partial<EngagementEvent> = {}): EngagementEvent => ({
  id: "page-1",
  teamId: "team-1",
  sessionId: "view-1",
  documentId: "document-1",
  occurredAt: now,
  kind: "page",
  versionNumber: 2,
  pageNumber: 1,
  activeDurationMs: 45_000,
  ...extra,
});
const score = (
  events: EngagementEvent[],
  extra: Partial<Parameters<typeof scoreEngagement>[0]> = {},
) =>
  scoreEngagement({ teamId: "team-1", events, documents: docs, now, ...extra });

test("missing analytics remain unavailable instead of fabricating zero reading/completion", () => {
  const empty = score([]);
  assert.equal(empty.score, null);
  assert.equal(empty.confidence, "insufficient");
  const sparse = score([session()]);
  assert.equal(sparse.metrics.completionPercentage, null);
  assert.equal(sparse.metrics.activeDurationMs, null);
  assert.equal(sparse.confidence, "partial");
  assert.ok(sparse.score! < 40);
});

test("replayed IDs and reissued identical page events do not inflate engagement", () => {
  const events = [session(), page()];
  const once = score(events);
  const twice = score([...events, ...events, page({ id: "reissued-id" })]);
  assert.equal(twice.score, once.score);
  assert.equal(twice.metrics.activeDurationMs, 45_000);
  assert.equal(twice.exclusions.duplicate, 3);
});

test("team/document boundaries hold even for bot signals sharing a session id", () => {
  const result = score([
    session(),
    page(),
    page({ id: "foreign-team", teamId: "team-2", isBot: true }),
    page({ id: "foreign-document", documentId: "document-2", isBot: true }),
  ]);
  assert.equal(result.exclusions.outOfScope, 2);
  assert.equal(result.exclusions.bot, 0);
  assert.equal(result.metrics.sessions, 1);
});

test("bot sessions are excluded including their PostgreSQL session record", () => {
  const result = score([session(), page({ isBot: true })]);
  assert.equal(result.score, null);
  assert.equal(result.exclusions.bot, 2);
  assert.equal(
    score([session({ userAgent: "HeadlessChrome/130" })]).score,
    null,
  );
});

test("out-of-window bot events do not suppress valid sessions", () => {
  const result = score([
    session(),
    page(),
    page({
      id: "future-bot",
      isBot: true,
      occurredAt: now.getTime() + 1,
    }),
  ]);
  assert.equal(result.metrics.sessions, 1);
  assert.equal(result.exclusions.outsideWindow, 1);
  assert.equal(result.exclusions.bot, 0);
});

test("abnormal bursts, durations and future activity cannot pump the score", () => {
  const burst = Array.from({ length: 121 }, (_, i) =>
    page({
      id: `burst-${i}`,
      pageNumber: i + 1,
      occurredAt: new Date(now.getTime() - 10_000 - i),
    }),
  );
  const result = score([session(), ...burst]);
  assert.equal(result.score, null);
  assert.equal(result.exclusions.abnormal, 122);
  assert.equal(score([page({ activeDurationMs: Number.NaN })]).score, null);
  assert.equal(
    score([page({ occurredAt: "2100-01-01" })]).exclusions.outsideWindow,
    1,
  );
});

test("page completion uses current versions, valid page bounds and active reading", () => {
  assert.equal(score([page()]).metrics.completionPercentage, 50);
  assert.equal(
    score([page(), page({ id: "page-2", pageNumber: 2 })]).metrics
      .completionPercentage,
    100,
  );
  assert.equal(
    score([page({ versionNumber: 1 })]).metrics.completionPercentage,
    null,
  );
  assert.equal(
    score([page()], { documents: [{ ...docs[0], versionNumber: undefined }] })
      .metrics.completionPercentage,
    null,
  );
  assert.equal(
    score([page({ pageNumber: 30 })]).metrics.completionPercentage,
    null,
  );
  assert.equal(
    score([page({ activeDurationMs: 0 })]).metrics.completionPercentage,
    0,
  );
});

test("completion reports the observed subset and limits score points for missing telemetry", () => {
  const observed = [page(), page({ id: "page-2", pageNumber: 2 })];
  const measured = score(observed);
  const partial = score(
    [...observed, session({ id: "other-visit", documentId: "document-2" })],
    {
      documents: [
        ...docs,
        { id: "document-2", pageCount: 10, versionNumber: 1 },
      ],
    },
  );
  assert.equal(partial.metrics.completionPercentage, 100);
  assert.equal(partial.metrics.completionDocumentsObserved, 1);
  assert.equal(partial.metrics.documentsViewed, 2);
  assert.equal(
    partial.factors.find((factor) => factor.key === "completion")?.value,
    0.5,
  );
  assert.ok(partial.dataCoverage < measured.dataCoverage);
});

test("reading normalizes for document length and missing evidence never increases score", () => {
  const short = score([page()], { documents: [{ ...docs[0], pageCount: 2 }] });
  const long = score([page()], { documents: [{ ...docs[0], pageCount: 100 }] });
  assert.ok(short.score! > long.score!);
  const available = score([session(), page()]);
  const missing = score([session()]);
  assert.ok(available.score! > missing.score!);
  assert.ok(available.dataCoverage > missing.dataCoverage);
  assert.equal(
    score([session(), page()], { analyticsComplete: false }).confidence,
    "partial",
  );
});

test("time decay halves points after configured half-life without inventing a trend", () => {
  const fresh = score([session(), page()]);
  const olderNow = new Date(now.getTime() + 14 * 86_400_000);
  const older = score([session(), page()], { now: olderNow });
  assert.equal(older.metrics.decayMultiplier, 0.5);
  assert.ok(Math.abs(older.score! - fresh.score! / 2) <= 1);
  assert.equal(compareEngagementScores(fresh, null).direction, "unavailable");
  assert.equal(compareEngagementScores(older, fresh).direction, "down");
});

test("only authorized downloads contribute and configuration rejects unknown or unsafe values", () => {
  assert.equal(score([session({ kind: "download" })]).score, null);
  assert.equal(
    score([session({ kind: "download", authorizedDownload: true })]).metrics
      .authorizedDownloads,
    1,
  );
  assert.throws(() => resolveScoringPreferences({ halfLifeDays: 0 }));
  assert.throws(() => resolveScoringPreferences({ weights: { views: -1 } }));
  assert.throws(() =>
    resolveScoringPreferences({ weights: { madeUp: 100 } as never }),
  );
  assert.throws(() =>
    resolveScoringPreferences({
      weights: Object.fromEntries(
        Object.keys(resolveScoringPreferences().weights).map((key) => [key, 0]),
      ) as never,
    }),
  );
});

test("session identity is stable across page updates and anonymous sessions stay separate", () => {
  const identified = score([session(), page()]);
  const events = [
    session(),
    page(),
    page({ id: "anonymous", sessionId: "anon-view" }),
  ];
  const workspace = buildWorkspaceAnalytics({
    teamId: "team-1",
    profiles: [
      {
        id: "investor-1",
        email: "reviewer@example.test",
        verified: true,
        score: identified,
      },
    ],
    events,
    documents: docs,
    identifiedSessionIds: new Set(["view-1"]),
    now,
  });
  assert.equal(workspace.identifiedViewers, 1);
  assert.equal(workspace.verifiedViewers, 1);
  assert.equal(workspace.anonymousSessions, 1);
  assert.equal(workspace.mostViewedDocuments[0].sessions, 2);
  assert.equal(identified.metrics.sessions, 1);
});

test("workspace pages use valid current versions and cap repeat reading time", () => {
  const events = [
    session(),
    page({ activeDurationMs: 500_000 }),
    page({
      id: "second-read",
      occurredAt: now.getTime() - 1,
      activeDurationMs: 500_000,
    }),
    page({ id: "stale-page", versionNumber: 1, pageNumber: 2 }),
    page({ id: "outside-page-count", pageNumber: 3 }),
    session({ id: "return", sessionId: "view-2" }),
    session({
      id: "missing-duration",
      sessionId: "view-3",
      documentId: "document-2",
    }),
    session({
      id: "download-only",
      sessionId: "download-only",
      kind: "download",
      authorizedDownload: true,
    }),
  ];
  const workspace = buildWorkspaceAnalytics({
    teamId: "team-1",
    profiles: [],
    events,
    documents: [...docs, { id: "document-2" }],
    identifiedSessionOwners: new Map([
      ["view-1", "investor-1"],
      ["view-2", "investor-1"],
    ]),
    now,
  });
  assert.equal(workspace.totalSessions, 3);
  assert.equal(workspace.anonymousSessions, 1);
  assert.equal(workspace.activityTrend[0].identifiedViewers, 1);
  assert.deepEqual(workspace.mostViewedPages, [
    {
      documentId: "document-1",
      pageNumber: 1,
      sessions: 1,
      activeDurationMs: 600_000,
    },
  ]);
  assert.equal(workspace.mostViewedDocuments[0].activeDurationMs, 600_000);
  assert.equal(workspace.mostViewedDocuments[1].activeDurationMs, null);
});

test("summaries, reports and email drafts cite real events and require human approval", () => {
  const result = score([session(), page()]);
  const report = buildEngagementSummary({ name: "Reviewer", score: result });
  assert.match(report.summary, /1 distinct viewing session/);
  assert.ok(report.insights.some((i) => i.evidenceEventIds.includes("page-1")));
  assert.ok(
    report.limitations.some((text) =>
      text.includes("does not establish investment intent"),
    ),
  );
  const draft = buildFollowUpDraft({
    name: "Reviewer",
    score: result,
    documentNames: ["Pitch deck"],
  });
  assert.equal(draft.requiresApproval, true);
  assert.match(draft.body, /Pitch deck/);
  assert.doesNotMatch(
    draft.body,
    /interested in investing|committed to invest/,
  );
  const workspace = buildWorkspaceReport({
    profiles: [
      {
        id: "reviewer",
        email: "reviewer@example.test",
        verified: true,
        score: result,
      },
    ],
    period: "daily",
    now,
  });
  assert.equal(workspace.activeViewers, 1);
  assert.equal(workspace.period, "daily");
});

test("optional AI never runs without opt-in and rejects invented evidence or malformed outputs", async () => {
  const insights = buildEngagementSummary({ score: score([page()]) }).insights;
  let calls = 0;
  const generate = async () => {
    calls++;
    return JSON.stringify({ ids: insights.map((i) => i.id).reverse() });
  };
  assert.equal(
    (
      await rankEvidenceInsights({
        insights,
        externalAIEnabled: false,
        generate,
      })
    ).source,
    "deterministic",
  );
  assert.equal(calls, 0);
  assert.equal(
    (
      await rankEvidenceInsights({
        insights,
        externalAIEnabled: true,
        generate,
      })
    ).source,
    "ai-ranked",
  );
  const malicious = await rankEvidenceInsights({
    insights,
    externalAIEnabled: true,
    generate: async () => JSON.stringify({ ids: ["investor_will_commit"] }),
  });
  assert.equal(malicious.source, "deterministic");
  assert.deepEqual(malicious.insights, insights);
  assert.equal(
    (
      await rankEvidenceInsights({
        insights,
        externalAIEnabled: true,
        generate: async () => "not json",
      })
    ).source,
    "deterministic",
  );
});

const config: IntelligenceAutomationConfig = {
  enabled: true,
  triggers: [
    "first_visit",
    "repeat_visit",
    "score_threshold",
    "extended_reading",
    "completed_review",
    "renewed_activity",
    "follow_up_due",
  ],
  actions: ["notification", "email_draft"],
  scoreThreshold: 40,
  readingSeconds: 60,
  inactivityDays: 14,
  maxNotificationsPerDay: 20,
};

test("notification triggers use actual transitions and due-date keys rather than repeating snapshots", () => {
  const first = new Date(now.getTime() - 60_000);
  const original = [
    session({ occurredAt: first }),
    page({ occurredAt: first }),
  ];
  const previous = score(original);
  const events = [
    ...original,
    session({ id: "session-2", sessionId: "view-2" }),
    page({
      id: "page-2",
      sessionId: "view-2",
      pageNumber: 2,
      activeDurationMs: 90_000,
    }),
  ];
  const current = score(events);
  const evaluated = evaluateIntelligenceTriggers({
    current,
    previous,
    events,
    now,
    followUpAt: first,
    config,
  });
  assert.ok(evaluated.matches.some((m) => m.trigger === "repeat_visit"));
  assert.ok(evaluated.matches.some((m) => m.trigger === "completed_review"));
  assert.ok(evaluated.matches.some((m) => m.trigger === "extended_reading"));
  assert.ok(evaluated.matches.some((m) => m.trigger === "follow_up_due"));
  assert.equal(
    evaluateIntelligenceTriggers({ current, previous: current, config, now })
      .matches.length,
    0,
  );
  assert.equal(
    evaluateIntelligenceTriggers({
      current,
      previous,
      config,
      now,
      notifiedToday: 20,
    }).matches.length,
    0,
  );
  assert.equal(
    evaluateIntelligenceTriggers({
      current,
      previous,
      config,
      now,
      lastNotifiedAt: now,
    }).matches.length,
    0,
  );
});

test("renewed activity requires a real inactivity gap, not merely an old first session", () => {
  const old = score([
    session({ occurredAt: new Date(now.getTime() - 20 * 86_400_000) }),
  ]);
  const current = score([session()]);
  assert.ok(
    evaluateIntelligenceTriggers({
      current,
      previous: old,
      config,
      now,
    }).matches.some((m) => m.trigger === "renewed_activity"),
  );
  assert.ok(
    !evaluateIntelligenceTriggers({
      current,
      previous: current,
      config,
      now,
    }).matches.some((m) => m.trigger === "renewed_activity"),
  );
});

test("Tinybird client validates both document and session scopes and reports partial payloads", async () => {
  const rows = [
    {
      id: "page-1",
      viewId: "view-1",
      documentId: "document-1",
      pageNumber: "1",
      versionNumber: 2,
      time: now.getTime(),
      duration: 5000,
      bot: 0,
    },
    {
      id: "foreign",
      viewId: "foreign-view",
      documentId: "document-1",
      pageNumber: "1",
      versionNumber: 2,
      time: now.getTime(),
      duration: 5000,
      bot: 0,
    },
  ];
  const fetcher: typeof fetch = async () =>
    new Response(JSON.stringify({ data: rows }), { status: 200 });
  const result = await fetchScopedPageEvents({
    teamId: "team-1",
    documentIds: ["document-1"],
    viewIds: ["view-1"],
    since: now.getTime() - 1000,
    until: now.getTime() + 1000,
    token: "unit-test-token",
    fetcher,
  });
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].activeDurationMs, 5000);
  assert.equal(result.complete, false);
  assert.equal(result.available, true);
  await assert.rejects(
    fetchScopedPageEvents({
      teamId: "team-1",
      documentIds: ["id,other"],
      viewIds: ["view-1"],
      since: 0,
      until: 100,
      token: "unit-test-token",
    }),
  );
  const denied = await fetchScopedPageEvents({
    teamId: "team-1",
    documentIds: ["document-1"],
    viewIds: ["view-1"],
    since: 0,
    until: 100,
    token: "unit-test-token",
    fetcher: async () =>
      new Response("secret provider details", { status: 401 }),
  });
  assert.equal(denied.available, false);
  assert.equal(denied.error, "Analytics provider returned HTTP 401");
});

test("Tinybird rows must match each view's canonical document and preserve missing duration", async () => {
  const valid = {
    id: "page-1",
    viewId: "view-1",
    documentId: "document-1",
    dataroomId: "unrelated-room",
    pageNumber: "1",
    versionNumber: 2,
    time: String(now.getTime()),
    duration: "0",
    bot: "1",
  };
  const data = [
    valid,
    { ...valid, id: "cross-pair", documentId: "document-2" },
    { ...valid, id: "no-duration", duration: null },
  ];
  const result = await fetchScopedPageEvents({
    teamId: "team-1",
    documentIds: ["document-1", "document-2"],
    viewIds: ["view-1", "view-2"],
    viewScopes: new Map([
      ["view-1", { documentId: "document-1", dataroomId: "authorized-room" }],
      ["view-2", { documentId: "document-2", dataroomId: null }],
    ]),
    since: now.getTime() - 1000,
    until: now.getTime() + 1000,
    token: "unit-test-token",
    fetcher: async () => new Response(JSON.stringify({ data })),
  });
  assert.equal(result.complete, false);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].dataroomId, "authorized-room");
  assert.equal(result.events[0].activeDurationMs, 0);
  assert.equal(result.events[0].isBot, true);
});
