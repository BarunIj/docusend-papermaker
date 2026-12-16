import type { Prisma } from "@prisma/client";

import prisma from "@/lib/prisma";
import {
  BUYER_READING_PAGE_LIMIT,
  type BuyerReadingPage,
  getBuyerReadingPages,
} from "@/lib/tinybird/buyer-reading";

import { estimateReadingTimes } from "./r38";
import {
  BUYER_WINDOW_DAYS,
  type BuyerDocumentVersion,
  type BuyerVisit,
  DAY_MS,
  analyzeBuyerEngagement,
} from "./scoring";
import { pageWordCount } from "./word-count";

const MAX_WINDOW_VIEWS = 500;
const MAX_REPORT_PAGES = 24_000;
const VIEW_BATCH_SIZE = 100;

async function collectBuyerVisits(
  teamId: string,
  dataroomId: string,
  currentStart: number,
  priorStart: number,
  now: number,
) {
  const where: Prisma.ViewWhereInput = {
    dataroomId,
    viewType: "DOCUMENT_VIEW",
    verified: true,
    isArchived: false,
    dataroomViewId: { not: null },
    OR: [{ teamId }, { teamId: null }],
    viewer: { teamId },
    document: { teamId, datarooms: { some: { dataroomId } } },
    link: {
      dataroomId,
      linkType: "DATAROOM_LINK",
      OR: [{ teamId }, { teamId: null }],
    },
  };
  function loadWindow(from: number, until: number) {
    return prisma.view.findMany({
      where: {
        ...where,
        viewedAt: { gte: new Date(from), lt: new Date(until) },
      },
      orderBy: [{ viewedAt: "desc" }, { id: "asc" }],
      take: MAX_WINDOW_VIEWS + 1,
      select: {
        id: true,
        linkId: true,
        dataroomViewId: true,
        documentId: true,
        viewedAt: true,
        viewer: { select: { email: true } },
      },
    });
  }

  const [recent, prior, users] = await Promise.all([
    loadWindow(currentStart, now),
    loadWindow(priorStart, currentStart),
    prisma.user.findMany({
      where: { teams: { some: { teamId } } },
      select: { email: true },
    }),
  ]);
  const teamEmails = new Set(
    users.flatMap(({ email }) => (email ? [email.trim().toLowerCase()] : [])),
  );
  const visits = [
    ...recent.slice(0, MAX_WINDOW_VIEWS),
    ...prior.slice(0, MAX_WINDOW_VIEWS),
  ].flatMap<BuyerVisit>((visit) => {
    const email = visit.viewer?.email.trim().toLowerCase();
    if (
      !email ||
      teamEmails.has(email) ||
      !visit.documentId ||
      !visit.dataroomViewId
    )
      return [];

    return [
      {
        id: visit.id,
        roomViewId: visit.dataroomViewId,
        linkId: visit.linkId,
        documentId: visit.documentId,
        email,
        viewedAt: visit.viewedAt.getTime(),
      },
    ];
  });

  return {
    visits,
    limited:
      recent.length > MAX_WINDOW_VIEWS || prior.length > MAX_WINDOW_VIEWS,
  };
}

async function loadBuyerVersions(
  teamId: string,
  dataroomId: string,
  pages: BuyerReadingPage[],
): Promise<BuyerDocumentVersion[]> {
  const pageNumbers = new Map<
    string,
    { documentId: string; versionNumber: number; pages: Set<number> }
  >();
  for (const page of pages) {
    const key = `${page.document_id}:${page.version_number}`;
    const version = pageNumbers.get(key);
    if (version) version.pages.add(page.page_number);
    else
      pageNumbers.set(key, {
        documentId: page.document_id,
        versionNumber: page.version_number,
        pages: new Set([page.page_number]),
      });
  }
  if (!pageNumbers.size) return [];

  const versions = await prisma.documentVersion.findMany({
    where: {
      document: { teamId, datarooms: { some: { dataroomId } } },
      OR: [...pageNumbers.values()].map(({ documentId, versionNumber }) => ({
        documentId,
        versionNumber,
      })),
      numPages: { gt: 0 },
    },
    select: {
      id: true,
      documentId: true,
      versionNumber: true,
      numPages: true,
      document: {
        select: {
          name: true,
          datarooms: { where: { dataroomId }, select: { id: true }, take: 1 },
        },
      },
    },
  });
  if (!versions.length) return [];

  const metadata = await prisma.documentPage.findMany({
    where: {
      OR: versions.map(({ id, documentId, versionNumber }) => ({
        versionId: id,
        pageNumber: {
          in: [
            ...(pageNumbers.get(`${documentId}:${versionNumber}`)?.pages ?? []),
          ],
        },
      })),
    },
    select: { versionId: true, pageNumber: true, metadata: true },
  });
  const density = new Map<string, Map<number, number>>();
  for (const row of metadata) {
    const words = pageWordCount(row.metadata);
    if (words === null) continue;
    const counts = density.get(row.versionId);
    if (counts) counts.set(row.pageNumber, words);
    else density.set(row.versionId, new Map([[row.pageNumber, words]]));
  }

  return versions.flatMap(
    ({ id, documentId, versionNumber, numPages, document }) => {
      if (!numPages || !document.datarooms[0]) return [];
      return [
        {
          documentId,
          roomDocumentId: document.datarooms[0].id,
          name: document.name,
          versionNumber,
          numPages,
          wordCounts: density.get(id) ?? new Map(),
        },
      ];
    },
  );
}

export async function loadBuyerEngagement(
  teamId: string,
  dataroomId: string,
  now = Date.now(),
) {
  const currentStart = now - BUYER_WINDOW_DAYS * DAY_MS;
  const priorStart = currentStart - BUYER_WINDOW_DAYS * DAY_MS;
  const { visits, limited } = await collectBuyerVisits(
    teamId,
    dataroomId,
    currentStart,
    priorStart,
    now,
  );
  const pages: BuyerReadingPage[] = [];
  let truncated = limited;

  const batches = [];
  for (let start = 0; start < visits.length; start += VIEW_BATCH_SIZE) {
    batches.push(
      visits
        .slice(start, start + VIEW_BATCH_SIZE)
        .map(({ id }) => id)
        .join(","),
    );
  }
  for (let start = 0; start < batches.length; start += 4) {
    const results = await Promise.all(
      batches.slice(start, start + 4).map((viewIds) =>
        getBuyerReadingPages({
          dataroomId,
          viewIds,
          since: priorStart,
          until: now,
        }),
      ),
    );
    for (const { data } of results) {
      truncated ||=
        data.length > BUYER_READING_PAGE_LIMIT ||
        data.length + pages.length > MAX_REPORT_PAGES;
      const remaining = Math.min(
        BUYER_READING_PAGE_LIMIT,
        MAX_REPORT_PAGES - pages.length,
      );
      pages.push(...data.slice(0, remaining));
    }
    if (pages.length >= MAX_REPORT_PAGES && start + 4 < batches.length) {
      truncated = true;
      break;
    }
  }

  const allowedVisits = new Map(visits.map((visit) => [visit.id, visit]));
  const roomPages = pages.filter((page) => {
    const visit = allowedVisits.get(page.view_id);
    return (
      visit &&
      visit.linkId === page.link_id &&
      visit.documentId === page.document_id
    );
  });
  const versions = await loadBuyerVersions(teamId, dataroomId, roomPages);
  const readingTimes = await estimateReadingTimes(versions);
  const report = analyzeBuyerEngagement({
    readingTimes,
    visits,
    versions,
    pages: roomPages,
    now,
    limited: truncated,
  });
  return { ...report, localDensityModel: !!readingTimes };
}

export type BuyerEngagementReport = Awaited<
  ReturnType<typeof loadBuyerEngagement>
>;

export type BuyerEngagementSnapshot =
  | {
      room: { id: string; name: string };
      status: "ready";
      canExport: boolean;
      report: BuyerEngagementReport;
    }
  | {
      room: { id: string; name: string };
      status: "unconfigured" | "unavailable";
    };
