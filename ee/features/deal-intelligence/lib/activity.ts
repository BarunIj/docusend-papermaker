import { fetchScopedPageEvents } from "../analytics/tinybird";
import { filterEngagementEvents } from "../scoring/engine";
import type {
  DocumentContext,
  EngagementEvent,
  ScoringPreferences,
} from "../scoring/types";
import { verifiedIdentity } from "./identity";

interface ViewRow {
  id: string;
  documentId: string | null;
  dataroomId: string | null;
  dataroomViewId: string | null;
  viewerEmail: string | null;
  viewerName: string | null;
  verified: boolean;
  viewedAt: Date;
  downloadedAt: Date | null;
  viewer: { id: string; teamId: string; email: string } | null;
}

type NormalizedView = ViewRow & { email: string | null; sessionId: string };

type ActivityInput = {
  teamId: string;
  views: NormalizedView[];
  since: Date;
  now: Date;
};

const MAX_BATCHES = 12;
const ID_BUDGET = 6500;

export function normalizeDealViews(
  views: ViewRow[],
  teamId: string,
  memberEmails: ReadonlySet<string>,
): NormalizedView[] {
  return views.flatMap((view) => {
    const email = verifiedIdentity(view, teamId);
    if (email && memberEmails.has(email)) return [];
    // A room session can contain several document-view records. Standalone visits
    // have their own namespace and cannot collide with a room parent ID.
    const sessionId = view.dataroomId
      ? `room:${view.dataroomId}:${view.dataroomViewId ?? view.id}`
      : `view:${view.id}`;
    return [{ ...view, email, sessionId }];
  });
}

/** Bound URL length and request fanout. PostgreSQL session counts stay available if telemetry is partial. */
export async function fetchPageBatches({
  teamId,
  views,
  since,
  now,
}: ActivityInput) {
  const batches: Map<
    string,
    { documentId: string; dataroomId: string | null }
  >[] = [];
  let batch = new Map<
    string,
    { documentId: string; dataroomId: string | null }
  >();
  let size = 0;
  let truncated = false;
  for (const view of views) {
    if (!view.documentId) continue;
    const rowSize = view.id.length + view.documentId.length + 6;
    if (size + rowSize > ID_BUDGET) {
      batches.push(batch);
      if (batches.length === MAX_BATCHES) {
        truncated = true;
        break;
      }
      batch = new Map();
      size = 0;
    }
    batch.set(view.id, {
      documentId: view.documentId,
      dataroomId: view.dataroomId,
    });
    size += rowSize;
  }
  if (batch.size && !truncated) batches.push(batch);
  const batchesResults = await Promise.all(
    batches.map(async (viewScopes) => {
      try {
        return await fetchScopedPageEvents({
          teamId,
          viewIds: [...viewScopes.keys()],
          documentIds: [
            ...new Set(
              [...viewScopes.values()].map((scope) => scope.documentId),
            ),
          ],
          viewScopes,
          since,
          until: now,
        });
      } catch {
        return {
          events: [],
          available: false,
          complete: false,
          error: "Page telemetry configuration or scope is invalid",
        };
      }
    }),
  );
  return {
    events: batchesResults.flatMap((result) => result.events),
    available: batchesResults.some((result) => result.available),
    complete: !truncated && batchesResults.every((result) => result.complete),
    error: truncated
      ? "Page telemetry is limited to the most recent sessions. Other session totals may include more activity."
      : batchesResults.find((result) => result.error)?.error,
  };
}

export function buildDealActivity(
  input: Pick<ActivityInput, "teamId" | "views" | "now"> & {
    pageEvents: EngagementEvent[];
    documents: DocumentContext[];
    preferences: ScoringPreferences;
  },
) {
  const { teamId, views, now, documents, preferences } = input;
  const viewById = new Map(views.map((view) => [view.id, view]));
  const rawEvents: EngagementEvent[] = [];
  const sourceByEventId = new Map<string, NormalizedView>();
  const add = (view: NormalizedView, event: EngagementEvent) => {
    if (sourceByEventId.has(event.id)) return;
    sourceByEventId.set(event.id, view);
    rawEvents.push(event);
  };
  for (const view of views) {
    const scope = {
      teamId,
      sessionId: view.sessionId,
      documentId: view.documentId,
      dataroomId: view.dataroomId,
    };
    add(view, {
      ...scope,
      id: `session:${view.id}`,
      kind: view.documentId ? "session" : "room",
      occurredAt: view.viewedAt,
    });
    if (view.downloadedAt)
      add(view, {
        ...scope,
        id: `download:${view.id}`,
        kind: "download",
        occurredAt: view.downloadedAt,
        authorizedDownload: true,
      });
  }
  for (const event of input.pageEvents) {
    const view = viewById.get(event.sessionId);
    if (
      event.teamId !== teamId ||
      !view?.documentId ||
      view.documentId !== event.documentId
    )
      continue;
    add(view, {
      ...event,
      id: `page:${event.id}`,
      sessionId: view.sessionId,
      dataroomId: view.dataroomId,
    });
  }
  const { events } = filterEngagementEvents({
    teamId,
    now,
    events: rawEvents,
    documents,
    preferences,
  });
  const verifiedViews = new Map<string, NormalizedView[]>();
  const verifiedEvents = new Map<string, EngagementEvent[]>();
  const verifiedSessions = new Set<string>();
  const verifiedSessionOwners = new Map<string, string>();
  const conflictingSessionOwners = new Set<string>();
  const unverified = new Set<string>();
  const anonymous = new Set<string>();
  for (const event of events) {
    const view = sourceByEventId.get(event.id)!;
    if (view.email) {
      const verified = verifiedEvents.get(view.email) ?? [];
      verified.push(event);
      verifiedEvents.set(view.email, verified);
      if (event.kind === "download") continue;
      verifiedSessions.add(view.sessionId);
      const prior = verifiedSessionOwners.get(view.sessionId);
      if (prior && prior !== view.email)
        conflictingSessionOwners.add(view.sessionId);
      else verifiedSessionOwners.set(view.sessionId, view.email);
    } else if (event.kind === "download") {
      continue;
    } else if (view.viewerEmail) {
      unverified.add(view.sessionId);
    } else {
      anonymous.add(view.sessionId);
    }
  }
  const acceptedIds = new Set(events.map((event) => event.id));
  // Preserve the descending timeline order from the SQL lookup.
  for (const view of views) {
    if (!view.email || !acceptedIds.has(`session:${view.id}`)) continue;
    const verified = verifiedViews.get(view.email) ?? [];
    verified.push(view);
    verifiedViews.set(view.email, verified);
  }
  for (const sessionId of verifiedSessions) {
    unverified.delete(sessionId);
    anonymous.delete(sessionId);
  }
  for (const sessionId of unverified) anonymous.delete(sessionId);
  for (const sessionId of conflictingSessionOwners)
    verifiedSessionOwners.delete(sessionId);
  return {
    events,
    verifiedViews,
    verifiedEvents,
    verifiedSessions,
    verifiedSessionOwners,
    unverifiedSessions: unverified.size,
    anonymousSessions: anonymous.size,
  };
}
