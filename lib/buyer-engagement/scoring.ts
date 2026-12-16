import type { BuyerReadingPage } from "@/lib/tinybird/buyer-reading";

export const DAY_MS = 24 * 60 * 60 * 1_000;
export const BUYER_WINDOW_DAYS = 30;
export const MIN_DROP_OFF_COHORT = 20;
const COMPLETE_AFTER_MS = DAY_MS / 48;
const REPEAT_AFTER_MS = COMPLETE_AFTER_MS;

export type BuyerVisit = {
  id: string;
  roomViewId: string;
  linkId: string;
  documentId: string;
  email: string;
  viewedAt: number;
};

export type BuyerDocumentVersion = {
  documentId: string;
  roomDocumentId: string;
  name: string;
  versionNumber: number;
  numPages: number;
  wordCounts: ReadonlyMap<number, number>;
};

type Reading = {
  visit: BuyerVisit;
  version: BuyerDocumentVersion;
  pages: BuyerReadingPage[];
};

export type BuyerEngagementRow = {
  email: string;
  score: number;
  visits: number;
  documents: number;
  pages: number;
  activeSeconds: number;
  densityPages: number;
  lastAt: string;
};

export type BuyerDropOff = {
  roomDocumentId: string;
  documentName: string;
  versionNumber: number;
  earlyExitPercent: number;
  priorEarlyExitPercent: number;
  buyers: number;
  priorBuyers: number;
  commonExitPage: number | null;
};

function readingKey(documentId: string, versionNumber: number) {
  return `${documentId}:${versionNumber}`;
}

export function expectedReadingSeconds(wordCount: number | undefined) {
  return wordCount && wordCount > 0
    ? Math.max(8, Math.min(150, 6 + (60 * wordCount) / 220))
    : 20;
}

function qualifiedReadings(
  visits: BuyerVisit[],
  versions: BuyerDocumentVersion[],
  pages: BuyerReadingPage[],
  now: number,
): Reading[] {
  const visitById = new Map(visits.map((visit) => [visit.id, visit]));
  const versionByKey = new Map(
    versions.map((version) => [
      readingKey(version.documentId, version.versionNumber),
      version,
    ]),
  );
  const byVisit = new Map<string, Reading>();
  for (const page of pages) {
    const visit = visitById.get(page.view_id);
    const version = versionByKey.get(
      readingKey(page.document_id, page.version_number),
    );
    if (
      !visit ||
      !version ||
      page.link_id !== visit.linkId ||
      page.document_id !== visit.documentId ||
      page.page_number < 1 ||
      page.page_number > version.numPages ||
      page.active_ms < 1_000 ||
      page.first_at < visit.viewedAt ||
      page.first_at > page.last_at ||
      page.last_at > now
    ) {
      continue;
    }

    const key = `${visit.id}:${version.versionNumber}`;
    const reading = byVisit.get(key);
    if (reading) reading.pages.push(page);
    else byVisit.set(key, { visit, version, pages: [page] });
  }
  return [...byVisit.values()];
}

function scoreBuyer(
  email: string,
  readings: Reading[],
  readingTimes?: ReadonlyMap<number, number>,
): BuyerEngagementRow {
  const roomVisits = new Map<string, number>();
  const pages = new Map<
    string,
    { active: number; expected: number; measured: boolean }
  >();
  const documents = new Map<string, { seen: Set<number>; total: number }>();
  let lastAt = 0;

  for (const { visit, version, pages: observations } of readings) {
    const docKey = readingKey(version.documentId, version.versionNumber);
    let document = documents.get(docKey);
    if (!document) {
      document = { seen: new Set(), total: version.numPages };
      documents.set(docKey, document);
    }
    const started = roomVisits.get(visit.roomViewId);
    if (started === undefined || started > visit.viewedAt) {
      roomVisits.set(visit.roomViewId, visit.viewedAt);
    }

    for (const observation of observations) {
      const page = observation.page_number;
      const key = `${docKey}:${page}`;
      const words = version.wordCounts.get(page);
      const expected =
        (words && readingTimes?.get(words)) || expectedReadingSeconds(words);
      const existing = pages.get(key);
      pages.set(key, {
        active: Math.min(
          (existing?.active ?? 0) + observation.active_ms / 1_000,
          2 * expected,
        ),
        expected,
        measured: Boolean(words),
      });
      document.seen.add(page);
      lastAt = Math.max(lastAt, observation.last_at);
    }
  }

  let visits = 0;
  let lastVisit = -Infinity;
  for (const started of [...roomVisits.values()].sort((a, b) => a - b)) {
    if (started - lastVisit >= REPEAT_AFTER_MS) {
      visits++;
      lastVisit = started;
    }
  }

  const uniqueDocuments = new Set(
    readings.map(({ version }) => version.documentId),
  ).size;
  const coverage =
    [...documents.values()].reduce(
      (sum, { seen, total }) => sum + seen.size / total,
      0,
    ) / documents.size;
  let depth = 0;
  let duration = 0;
  let densityPages = 0;
  for (const { active, expected, measured } of pages.values()) {
    depth += Math.min(active / expected, 1);
    duration += active;
    densityPages += Number(measured);
  }

  return {
    email,
    score: Math.round(
      100 *
        ((0.45 * depth) / pages.size +
          0.3 * coverage +
          0.15 * Math.min((visits - 1) / 2, 1) +
          0.1 * Math.min(uniqueDocuments / 3, 1)),
    ),
    visits,
    documents: uniqueDocuments,
    pages: pages.size,
    activeSeconds: Math.round(duration),
    densityPages,
    lastAt: new Date(lastAt).toISOString(),
  };
}

type ExitObservation = { seenAt: number; early: boolean; lastPage: number };

function completedReaders(readings: Reading[], end: number) {
  const cohorts = new Map<string, Map<string, ExitObservation>>();
  for (const { visit, version, pages } of readings) {
    if (version.numPages < 4) continue;
    const first = pages.reduce((best, page) =>
      page.first_at < best.first_at ? page : best,
    );
    const last = pages.reduce((best, page) =>
      page.last_at > best.last_at ? page : best,
    );
    if (last.last_at > end - COMPLETE_AFTER_MS || first.page_number !== 1)
      continue;

    const furthest = pages.reduce(
      (best, page) => Math.max(best, page.page_number),
      0,
    );
    const key = readingKey(version.documentId, version.versionNumber);
    let buyers = cohorts.get(key);
    if (!buyers) {
      buyers = new Map();
      cohorts.set(key, buyers);
    }
    const before = buyers.get(visit.email);
    if (!before || last.last_at > before.seenAt) {
      buyers.set(visit.email, {
        seenAt: last.last_at,
        early: furthest / version.numPages <= 0.35,
        lastPage: last.page_number,
      });
    }
  }
  return cohorts;
}

function compareDropOffs(
  recent: Reading[],
  past: Reading[],
  versions: BuyerDocumentVersion[],
  currentStart: number,
  now: number,
) {
  const currentCohorts = completedReaders(recent, now);
  const baselineCohorts = completedReaders(past, currentStart);
  const dropOffs: BuyerDropOff[] = [];
  let comparedDocuments = 0;

  for (const version of versions) {
    const key = readingKey(version.documentId, version.versionNumber);
    const current = currentCohorts.get(key);
    const baseline = baselineCohorts.get(key);
    if (!current || current.size < MIN_DROP_OFF_COHORT || !baseline) continue;

    const prior = [...baseline.entries()].filter(
      ([email]) => !current.has(email),
    );
    if (prior.length < MIN_DROP_OFF_COHORT) continue;
    comparedDocuments++;

    const exits = [...current.values()].filter(({ early }) => early);
    const priorExits = prior.filter(([, { early }]) => early).length;
    const currentRate = exits.length / current.size;
    const priorRate = priorExits / prior.length;
    const difference = currentRate - priorRate;
    if (difference < 0.15) continue;

    const pooled = (exits.length + priorExits) / (current.size + prior.length);
    const standardError = Math.sqrt(
      pooled * (1 - pooled) * (1 / current.size + 1 / prior.length),
    );
    if (!standardError || difference / standardError < 1.96) continue;

    const exitsByPage = new Map<number, number>();
    for (const { lastPage } of exits) {
      exitsByPage.set(lastPage, (exitsByPage.get(lastPage) ?? 0) + 1);
    }
    const common = [...exitsByPage].sort(
      (a, b) => b[1] - a[1] || a[0] - b[0],
    )[0];
    dropOffs.push({
      roomDocumentId: version.roomDocumentId,
      documentName: version.name,
      versionNumber: version.versionNumber,
      earlyExitPercent: Math.round(currentRate * 100),
      priorEarlyExitPercent: Math.round(priorRate * 100),
      buyers: current.size,
      priorBuyers: prior.length,
      commonExitPage: common && common[1] >= 5 ? common[0] : null,
    });
  }

  dropOffs.sort(
    (a, b) =>
      b.earlyExitPercent -
      b.priorEarlyExitPercent -
      (a.earlyExitPercent - a.priorEarlyExitPercent),
  );
  return { comparedDocuments, dropOffs };
}

export function analyzeBuyerEngagement({
  visits,
  versions,
  pages,
  now,
  limited,
  readingTimes,
}: {
  visits: BuyerVisit[];
  versions: BuyerDocumentVersion[];
  pages: BuyerReadingPage[];
  now: number;
  limited: boolean;
  readingTimes?: ReadonlyMap<number, number>;
}) {
  const currentStart = now - BUYER_WINDOW_DAYS * DAY_MS;
  const readings = qualifiedReadings(visits, versions, pages, now);
  const recent = readings.filter(({ visit }) => visit.viewedAt >= currentStart);
  const byBuyer = new Map<string, Reading[]>();
  for (const reading of recent) {
    const { email } = reading.visit;
    const buyer = byBuyer.get(email);
    if (buyer) buyer.push(reading);
    else byBuyer.set(email, [reading]);
  }
  const buyers = [...byBuyer].map(([email, buyer]) =>
    scoreBuyer(email, buyer, readingTimes),
  );
  buyers.sort((a, b) => b.score - a.score || b.lastAt.localeCompare(a.lastAt));

  return {
    buyers,
    limited,
    ...(limited
      ? { comparedDocuments: 0, dropOffs: [] }
      : compareDropOffs(
          recent,
          readings.filter(({ visit }) => visit.viewedAt < currentStart),
          versions,
          currentStart,
          now,
        )),
  };
}
