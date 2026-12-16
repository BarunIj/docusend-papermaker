import { calculateLeadIntentScore } from "./intent-scoring";

export type IntentSettings = { threshold: number; keyPages: number[] };
export const defaultIntentSettings: IntentSettings = {
  threshold: 70,
  keyPages: [],
};

type PageDuration = { pageNumber: string; sum_duration: number };
type Visit = {
  verified: boolean;
  downloadedAt: Date | null;
  totalDuration: number;
  completionRate: number | string;
  duration: { data: PageDuration[] };
  versionNumPages: number;
};

// Tinybird returns a single row per page. Use full visit data, even when
// the other visits by this viewer fall outside the current Visitors page.
export function scoreVisit(
  visit: Visit,
  repeatVisits: number,
  settings: IntentSettings,
) {
  const pages = visit.duration.data
    .map(({ pageNumber, sum_duration }) => ({
      page: Number(pageNumber),
      ms: sum_duration,
    }))
    .filter(
      ({ page, ms }) =>
        Number.isSafeInteger(page) &&
        page > 0 &&
        (!visit.versionNumPages || page <= visit.versionNumPages) &&
        Number.isFinite(ms) &&
        ms > 0,
    )
    .sort((a, b) => b.ms - a.ms || a.page - b.page);

  // Without a manual selection, use the longest dwell of at least 30 seconds.
  const keyDwell = settings.keyPages.length
    ? pages.reduce(
        (sum, { page, ms }) =>
          sum + (settings.keyPages.includes(page) ? ms : 0),
        0,
      )
    : (pages[0]?.ms ?? 0) >= 30_000
      ? pages[0].ms
      : 0;
  const topPages = pages
    .filter(({ ms }) => ms >= 1000)
    .slice(0, 3)
    .map(({ page }) => page);
  const intent = calculateLeadIntentScore({
    totalDurationMs: visit.totalDuration,
    completionRate: Number(visit.completionRate),
    highIntentPageDwellMs: keyDwell,
    downloaded: Boolean(visit.downloadedAt),
    verifiedEmail: visit.verified,
    repeatVisits,
    threshold: settings.threshold,
  });
  return { intent, topPages };
}

export type VisitIntent = ReturnType<typeof scoreVisit>;
