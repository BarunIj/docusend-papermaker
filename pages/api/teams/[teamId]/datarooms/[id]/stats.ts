import { withTeamApi } from "@/lib/api/auth/with-session-team";
import { errorhandler } from "@/lib/errorHandler";
import prisma from "@/lib/prisma";
import { getTotalDataroomDuration } from "@/lib/tinybird";

export const config = { maxDuration: 120 };

export default withTeamApi(
  async ({ req, res, teamId }) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "Method not allowed" });
    }
    const { id: dataroomId, excludeTeamMembers } = req.query;
    if (
      typeof dataroomId !== "string" ||
      !dataroomId ||
      dataroomId.length > 128
    ) {
      return res.status(400).json({ error: "Invalid room identifier" });
    }

    try {
      const room = await prisma.dataroom.findFirst({
        where: { id: dataroomId, teamId },
        select: { id: true },
      });
      if (!room) return res.status(404).json({ error: "Data room not found" });

      const [views, members] = await Promise.all([
        prisma.view.findMany({
          where: {
            dataroomId,
            isArchived: false,
            OR: [
              { teamId },
              {
                teamId: null,
                link: { OR: [{ teamId }, { teamId: null, dataroomId }] },
              },
            ],
          },
          select: {
            id: true,
            viewedAt: true,
            viewType: true,
            viewerEmail: true,
          },
        }),
        excludeTeamMembers === "true"
          ? prisma.user.findMany({
              where: { teams: { some: { teamId } } },
              select: { email: true },
            })
          : [],
      ]);
      const memberEmails = new Set(
        members.flatMap(({ email }) => (email ? [email.toLowerCase()] : [])),
      );
      const visible = views.filter(
        ({ viewerEmail }) =>
          !viewerEmail || !memberEmails.has(viewerEmail.toLowerCase()),
      );
      const dataroomViews = visible
        .filter(({ viewType }) => viewType === "DATAROOM_VIEW")
        .map(({ id, viewedAt }) => ({ id, viewedAt }));
      const documentViews = visible
        .filter(({ viewType }) => viewType === "DOCUMENT_VIEW")
        .map(({ id, viewedAt }) => ({ id, viewedAt }));

      let duration: { viewId: string; sum_duration: number }[] = [];
      let total_duration: number | null = documentViews.length ? null : 0;
      if (documentViews.length && process.env.TINYBIRD_TOKEN) {
        try {
          const documentViewIds = new Set(documentViews.map(({ id }) => id));
          const result = await getTotalDataroomDuration({
            dataroomId,
            excludedViewIds: [],
            excludedLinkIds: [],
            since: 0,
          });
          duration = result.data.filter(
            ({ viewId, sum_duration }) =>
              documentViewIds.has(viewId) &&
              Number.isFinite(sum_duration) &&
              sum_duration >= 0,
          );
          total_duration = duration.reduce(
            (total, { sum_duration }) => total + sum_duration,
            0,
          );
        } catch {
          // Analytics provider outages should not hide the recorded visit counts.
        }
      }

      return res
        .status(200)
        .json({ dataroomViews, documentViews, duration, total_duration });
    } catch (error) {
      errorhandler(error, res);
    }
  },
  { requiredPermissions: ["analytics.read"], dataroomParam: "id" },
);
