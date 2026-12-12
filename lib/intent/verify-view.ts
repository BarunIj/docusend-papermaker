import type { NextApiRequest } from "next";

import { verifyDataroomSessionInPagesRouter } from "@/lib/auth/dataroom-auth";
import { verifyLinkSessionInPagesRouter } from "@/lib/auth/link-session";
import prisma from "@/lib/prisma";

// The same recorded analytics feed both the dashboard and outbound alerts.
// Bind each event to its viewer session before writing any metrics.
export async function verifyTrackedView(
  req: NextApiRequest,
  ids: {
    linkId: string;
    documentId: string;
    viewId: string;
    dataroomId?: string | null;
  },
) {
  const { linkId, documentId, viewId, dataroomId } = ids;
  if (!linkId || !documentId || !viewId) return false;
  if (!dataroomId) {
    const session = await verifyLinkSessionInPagesRouter(req, linkId);
    return (
      session?.linkType === "DOCUMENT_LINK" &&
      session.viewId === viewId &&
      session.documentId === documentId
    );
  }

  const room = await verifyDataroomSessionInPagesRouter(
    req,
    linkId,
    dataroomId,
  );
  if (!room) return false;
  const visit = await prisma.view.findFirst({
    where: {
      id: viewId,
      linkId,
      documentId,
      dataroomId,
      dataroomViewId: room.viewId,
      viewType: "DOCUMENT_VIEW",
      isArchived: false,
    },
    select: { id: true },
  });
  return Boolean(visit);
}
