import type { NextApiRequest } from "next";

import { getDataroomSessionByLinkIdInPagesRouter } from "@/lib/auth/dataroom-auth";
import { primaryPdfVersion } from "@/lib/investor-analytics/pdf";
import prisma from "@/lib/prisma";
import { publishBuyerReading } from "@/lib/tinybird/buyer-reading";

const AUTOMATED_USER_AGENT =
  /headless|phantomjs|puppeteer|playwright|selenium|curl\/|python-requests|^unknown$/i;

export async function recordBuyerReading(
  request: NextApiRequest,
  event: {
    id: string;
    linkId: string;
    documentId: string;
    viewId: string;
    dataroomId?: string | null;
    versionNumber?: number;
    time: number;
    duration: number;
    pageNumber: string;
    ua?: string;
    bot?: boolean;
  },
  verifiedRoom?: Awaited<
    ReturnType<typeof getDataroomSessionByLinkIdInPagesRouter>
  >,
) {
  const pageNumber = Number(event.pageNumber);
  const versionNumber = event.versionNumber ?? 1;
  if (
    (!process.env.TINYBIRD_TOKEN?.trim() &&
      process.env.INVESTOR_PAGE_MEASUREMENT_ENABLED !== "true") ||
    event.bot ||
    !event.ua ||
    AUTOMATED_USER_AGENT.test(event.ua) ||
    request.headers["sec-fetch-site"] === "cross-site" ||
    !Number.isSafeInteger(pageNumber) ||
    pageNumber < 1 ||
    pageNumber > 4_294_967_295 ||
    !Number.isInteger(versionNumber) ||
    versionNumber < 1 ||
    versionNumber > 65_535 ||
    event.duration < 1_000
  ) {
    return;
  }

  try {
    const session =
      verifiedRoom ??
      (await getDataroomSessionByLinkIdInPagesRouter(request, event.linkId));
    if (
      !session?.verified ||
      !session.viewerId ||
      session.linkId !== event.linkId ||
      (event.dataroomId && event.dataroomId !== session.dataroomId)
    ) {
      return;
    }

    const view = await prisma.view.findFirst({
      where: {
        id: event.viewId,
        dataroomId: session.dataroomId,
        dataroomViewId: session.viewId,
        linkId: session.linkId,
        viewerId: session.viewerId,
        documentId: event.documentId,
        viewType: "DOCUMENT_VIEW",
        verified: true,
        isArchived: false,
        link: {
          dataroomId: session.dataroomId,
          isArchived: false,
          deletedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          dataroom: { isFrozen: false },
        },
        document: {
          datarooms: { some: { dataroomId: session.dataroomId } },
          versions: {
            some: {
              versionNumber,
              ...primaryPdfVersion,
              numPages: { gte: pageNumber },
            },
          },
        },
      },
      select: { id: true },
    });
    if (!view) return;

    if (process.env.INVESTOR_PAGE_MEASUREMENT_ENABLED === "true") {
      const { capture } = await import("@/lib/investor-analytics/capture");
      await capture({
        viewId: view.id,
        roomId: session.dataroomId,
        parentId: session.viewId,
        viewerId: session.viewerId,
        linkId: session.linkId,
        documentId: event.documentId,
        page: pageNumber,
        versionNumber,
        end: event.time,
        duration: event.duration,
        eventId: event.id,
      }).catch(() => console.warn("Investor measurement unavailable"));
    }
    if (!process.env.TINYBIRD_TOKEN?.trim()) return;
    await publishBuyerReading({
      event_id: event.id,
      dataroom_id: session.dataroomId,
      view_id: view.id,
      link_id: session.linkId,
      document_id: event.documentId,
      version_number: versionNumber,
      page_number: pageNumber,
      sample_time: event.time,
      duration_ms: Math.min(event.duration, 15_000),
    });
  } catch {
    // The existing page analytics ingestion remains available independently.
  }
}
