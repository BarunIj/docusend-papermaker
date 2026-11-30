import assert from "node:assert/strict";
import { test } from "node:test";

import { buildDealActivity, normalizeDealViews } from "../lib/activity";
import { DEFAULT_SCORING_PREFERENCES } from "../scoring/engine";
import type { EngagementEvent } from "../scoring/types";

const now = new Date("2026-11-30T12:00:00Z");
const teamId = "team-1";
const documents = [
  { id: "document-1", pageCount: 2, versionNumber: 1 },
  { id: "document-2", pageCount: 1, versionNumber: 1 },
];
const baseView = {
  id: "view-1",
  documentId: "document-1",
  dataroomId: "room-1",
  dataroomViewId: "room-session-1",
  viewerEmail: "verified@example.test",
  viewerName: "Viewer",
  verified: true,
  viewedAt: new Date(now.getTime() - 60_000),
  downloadedAt: null,
  viewer: null,
};
const page: EngagementEvent = {
  id: "page-1",
  teamId,
  sessionId: "view-1",
  documentId: "document-1",
  dataroomId: "foreign-room",
  occurredAt: now,
  kind: "page",
  pageNumber: 1,
  versionNumber: 1,
  activeDurationMs: 10_000,
};

test("binds page telemetry to its authorized view and groups related room visits without merging identity claims", () => {
  const views = normalizeDealViews(
    [
      baseView,
      { ...baseView, id: "view-2", documentId: "document-2", verified: false },
      {
        ...baseView,
        id: "view-3",
        dataroomViewId: "member-session",
        viewerEmail: "member@example.test",
      },
    ],
    teamId,
    new Set(["member@example.test"]),
  );
  const activity = buildDealActivity({
    teamId,
    views,
    documents,
    now,
    preferences: DEFAULT_SCORING_PREFERENCES,
    pageEvents: [page, { ...page, id: "mismatched", documentId: "document-2" }],
  });
  assert.equal(activity.verifiedViews.get(baseView.viewerEmail)?.length, 1);
  assert.equal(activity.verifiedEvents.get(baseView.viewerEmail)?.length, 2);
  assert.equal(
    activity.verifiedSessionOwners.get("room:room-1:room-session-1"),
    baseView.viewerEmail,
  );
  assert.equal(
    new Set(activity.events.map((event) => event.sessionId)).size,
    1,
  );
  assert.equal(
    activity.events.find((event) => event.kind === "page")?.dataroomId,
    "room-1",
  );
  assert.ok(
    !activity.events.some((event) => String(event.id).includes("mismatched")),
  );
});

test("bot page evidence removes its room session from the pipeline and retains legitimate anonymous totals", () => {
  const views = normalizeDealViews(
    [
      baseView,
      {
        ...baseView,
        id: "view-2",
        dataroomViewId: "anonymous-session",
        viewerEmail: null!,
        verified: false,
      },
    ],
    teamId,
    new Set(),
  );
  const activity = buildDealActivity({
    teamId,
    views,
    documents,
    now,
    preferences: DEFAULT_SCORING_PREFERENCES,
    pageEvents: [{ ...page, isBot: true }],
  });
  assert.equal(activity.verifiedViews.size, 0);
  assert.equal(activity.anonymousSessions, 1);
  assert.equal(activity.events.length, 1);
});
