import type { EngagementEvent } from "../scoring/types";

export interface ScopedPageEventsInput {
  teamId: string;
  /** Obtain both sets from authenticated, permission-filtered PostgreSQL queries. */
  documentIds: string[];
  viewIds: string[];
  /** Canonical document and room for each authorized PostgreSQL view. */
  viewScopes?: ReadonlyMap<
    string,
    { documentId: string; dataroomId: string | null }
  >;
  since: Date | number;
  until: Date | number;
  token?: string;
  baseUrl?: string;
  fetcher?: typeof fetch;
}

export interface PageEventsResult {
  events: EngagementEvent[];
  available: boolean;
  complete: boolean;
  error?: string;
}

const PIPE = "get_deal_engagement_events__v1";
const ROW_LIMIT = 10_000;
const validId = (value: string) => /^[A-Za-z0-9_-]{1,160}$/.test(value);

/** No inferred analytics: absent credentials or an undeployed pipe yield explicit partial data. */
export async function fetchScopedPageEvents(
  input: ScopedPageEventsInput,
): Promise<PageEventsResult> {
  if (
    !input.teamId ||
    !input.documentIds.every(validId) ||
    !input.viewIds.every(validId)
  )
    throw new Error("Invalid analytics scope");
  if (input.documentIds.length > 500 || input.viewIds.length > 2000)
    return {
      events: [],
      available: false,
      complete: false,
      error: "Analytics scope exceeds batch limit",
    };
  if (!input.documentIds.length || !input.viewIds.length)
    return { events: [], available: true, complete: true };
  const token = input.token ?? process.env.TINYBIRD_TOKEN;
  if (!token)
    return {
      events: [],
      available: false,
      complete: false,
      error: "Tinybird is not configured",
    };
  const since = Number(input.since);
  const until = Number(input.until);
  if (!Number.isFinite(since) || !Number.isFinite(until) || since >= until)
    throw new Error("Invalid analytics time window");
  const baseUrl =
    input.baseUrl ?? process.env.TINYBIRD_BASE_URL ?? "https://api.tinybird.co";
  let url: URL;
  try {
    url = new URL(`/v0/pipes/${PIPE}.json`, baseUrl);
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error("Invalid provider URL");
  } catch {
    return {
      events: [],
      available: false,
      complete: false,
      error: "Analytics provider URL must be a valid HTTPS URL",
    };
  }
  url.searchParams.set(
    "documentIds",
    [...new Set(input.documentIds)].join(","),
  );
  url.searchParams.set("viewIds", [...new Set(input.viewIds)].join(","));
  url.searchParams.set("since", String(since));
  url.searchParams.set("until", String(until));
  try {
    const response = await (input.fetcher ?? fetch)(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    if (!response.ok)
      return {
        events: [],
        available: false,
        complete: false,
        error: `Analytics provider returned HTTP ${response.status}`,
      };
    const payload: unknown = await response.json();
    if (!isObject(payload) || !Array.isArray(payload.data))
      return {
        events: [],
        available: false,
        complete: false,
        error: "Analytics provider returned an invalid response",
      };
    const documents = new Set(input.documentIds);
    const views = new Set(input.viewIds);
    const events: EngagementEvent[] = [];
    let invalid = false;
    for (const row of payload.data.slice(0, ROW_LIMIT)) {
      if (
        !isObject(row) ||
        typeof row.id !== "string" ||
        !validId(row.id) ||
        typeof row.viewId !== "string" ||
        typeof row.documentId !== "string" ||
        !documents.has(row.documentId) ||
        !views.has(row.viewId)
      ) {
        invalid = true;
        continue;
      }
      const scope = input.viewScopes?.get(row.viewId);
      if (input.viewScopes && scope?.documentId !== row.documentId) {
        invalid = true;
        continue;
      }
      const time = parseUnsignedInteger(row.time);
      const duration = parseUnsignedInteger(row.duration);
      const pageNumber = parseUnsignedInteger(row.pageNumber);
      const versionNumber = parseUnsignedInteger(row.versionNumber);
      if (
        time === null ||
        time < since ||
        time >= until ||
        duration === null ||
        duration > 1_800_000 ||
        pageNumber === null ||
        pageNumber < 1 ||
        versionNumber === null ||
        versionNumber < 1
      ) {
        invalid = true;
        continue;
      }
      const dataroomId = scope
        ? scope.dataroomId
        : typeof row.dataroomId === "string" && validId(row.dataroomId)
          ? row.dataroomId
          : null;
      events.push({
        id: row.id,
        teamId: input.teamId,
        sessionId: row.viewId,
        documentId: row.documentId,
        dataroomId,
        occurredAt: time,
        kind: "page",
        pageNumber,
        versionNumber,
        activeDurationMs: duration,
        isBot: row.bot === 1 || row.bot === "1" || row.bot === true,
        userAgent: typeof row.ua === "string" ? row.ua : null,
      });
    }
    return {
      events,
      available: true,
      complete: !invalid && payload.data.length <= ROW_LIMIT,
      ...(invalid
        ? { error: "Some analytics rows failed scope or shape validation" }
        : payload.data.length > ROW_LIMIT
          ? { error: "Analytics response is truncated" }
          : {}),
    };
  } catch {
    // Provider error bodies can contain secrets or document identifiers; never forward them.
    return {
      events: [],
      available: false,
      complete: false,
      error: "Analytics provider is unavailable",
    };
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseUnsignedInteger(value: unknown): number | null {
  if (
    typeof value !== "number" &&
    (typeof value !== "string" || !/^\d+$/.test(value))
  )
    return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}
