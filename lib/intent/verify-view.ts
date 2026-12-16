import type { NextApiRequest } from "next";

import { getDataroomSessionByLinkIdInPagesRouter } from "@/lib/auth/dataroom-auth";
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
    if (
      session?.linkType === "DOCUMENT_LINK" &&
      session.viewId === viewId &&
      session.documentId === documentId
    )
      return { dataroomId: null, room: null };
  }

  // Some viewers omit the room ID on unload. Resolve it from the session
  // and still require the document visit to belong to that exact room visit.
  const room = await getDataroomSessionByLinkIdInPagesRouter(req, linkId);
  if (!room || (dataroomId && room.dataroomId !== dataroomId)) return false;
  const visit = await prisma.view.findFirst({
    where: {
      id: viewId,
      linkId,
      documentId,
      dataroomId: room.dataroomId,
      dataroomViewId: room.viewId,
      viewType: "DOCUMENT_VIEW",
      isArchived: false,
    },
    select: { id: true },
  });
  return visit ? { dataroomId: room.dataroomId, room } : false;
}
