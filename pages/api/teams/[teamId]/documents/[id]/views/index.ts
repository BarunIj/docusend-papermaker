import { Prisma } from "@prisma/client";

import { withTeamApi } from "@/lib/api/auth/with-session-team";
import { assertDocumentAccess } from "@/lib/api/rbac/entitlements";
import { isDataroomScopedRole } from "@/lib/api/rbac/permissions";
import { LIMITS } from "@/lib/constants";
import { errorhandler } from "@/lib/errorHandler";
import { visitCounts } from "@/lib/intent/visit-counts";
import { defaultIntentSettings, scoreVisit } from "@/lib/intent/visit-intent";
import { documentMetrics, videoMetrics } from "@/lib/intent/visit-metrics";
import prisma from "@/lib/prisma";
import { getVideoEventsByDocument } from "@/lib/tinybird/pipes";
import { log } from "@/lib/utils";
import { eventsForView } from "@/lib/video-analytics/playback";

export default withTeamApi(
  async ({
    req,
    res,
    userId,
    teamId,
    role,
    permissions,
    allowedDataroomIds,
  }) => {
    if (req.method === "GET") {
      const docId = req.query.id;
      if (
        typeof docId !== "string" ||
        (req.query.dataroomId && typeof req.query.dataroomId !== "string")
      ) {
        return res.status(400).end("Invalid document or room");
      }
      // Optional dataroom scoping. When `dataroomId` is provided the views are
      // partitioned into the room's own visits ("dataroom") and the document's
      // direct-link visits ("other"). This powers the dataroom document page,
      // which shows room visits primarily and keeps direct-link visits separate.
      const dataroomId = (req.query.dataroomId as string) || undefined;
      const scope = (req.query.scope as string) || undefined;

      // Parse and validate pagination parameters
      const rawPage = Number.parseInt((req.query.page as string) || "1", 10);
      const rawLimit = Number.parseInt((req.query.limit as string) || "10", 10);

      // Apply defaults for invalid values and enforce constraints
      const page = Number.isNaN(rawPage) || rawPage < 1 ? 1 : rawPage;
      const limit =
        Number.isNaN(rawLimit) || rawLimit < 1
          ? 10
          : Math.min(Math.max(rawLimit, 1), 100); // Min 1, Max 100
      const offset = (page - 1) * limit;

      if (isDataroomScopedRole(role)) {
        if (
          !dataroomId ||
          !allowedDataroomIds.includes(dataroomId) ||
          !(await assertDocumentAccess({
            userId,
            teamId,
            role,
            documentId: docId,
            allowedIds: [dataroomId],
          }))
        ) {
          return res.status(403).end("Forbidden");
        }
        if (scope === "other") {
          return res
            .status(200)
            .json({ viewsWithDuration: [], hiddenViewCount: 0, totalViews: 0 });
        }
      }
      const scopeWhere: Prisma.ViewWhereInput = {
        // Older views without a team still belong to the selected document.
        OR: [{ teamId }, { teamId: null }],
        ...(dataroomId && {
          dataroomId: scope === "other" ? null : dataroomId,
        }),
      };

      try {
        const team = await prisma.team.findUnique({
          where: {
            id: teamId,
            users: {
              some: {
                userId: userId,
              },
            },
          },
          select: {
            plan: true,
            pausedAt: true,
            pauseStartsAt: true,
            pauseEndsAt: true,
          },
        });

        if (!team) {
          return res.status(404).end("Team not found");
        }

        const document = await prisma.document.findUnique({
          where: { id: docId, teamId: teamId },
          select: {
            id: true,
            name: true,
            intentSettings: { select: { threshold: true, keyPages: true } },
            numPages: true,
            type: true,
            versions: {
              orderBy: { createdAt: "desc" },
              select: {
                versionNumber: true,
                createdAt: true,
                numPages: true,
                type: true,
                length: true,
              },
            },
          },
        });

        if (!document) {
          return res.status(404).end("Document not found");
        }

        const intentContext = {
          documentName: document.name,
          intentSettings: document.intentSettings ?? defaultIntentSettings,
          canEditIntent: permissions.has("webhooks.write"),
        };
        const pauseStartedAt = team.pauseStartsAt;

        // Build where clause for views - if team is paused, only show views before pause date
        const viewsWhereClause = {
          documentId: docId,
          isArchived: false,
          ...scopeWhere,
          ...(pauseStartedAt && {
            viewedAt: {
              lt: pauseStartedAt,
            },
          }),
        };

        // Check if document has any views first to avoid expensive query
        const viewCount = await prisma.view.count({
          where: viewsWhereClause,
        });

        if (viewCount === 0) {
          return res.status(200).json({
            ...intentContext,
            viewsWithDuration: [],
            hiddenViewCount: 0,
            totalViews: 0,
          });
        }

        const views = await prisma.view.findMany({
          skip: offset,
          take: limit,
          where: {
            documentId: docId,
            ...scopeWhere,
            ...(pauseStartedAt && {
              viewedAt: {
                lt: pauseStartedAt,
              },
            }),
          },
          orderBy: {
            viewedAt: "desc",
          },
          include: {
            link: {
              select: {
                name: true,
              },
            },
            feedbackResponse: {
              select: {
                id: true,
                data: true,
              },
            },
            agreementResponse: {
              select: {
                id: true,
                agreementId: true,
                signingStatus: true,
                signedAt: true,
                completedAt: true,
                agreement: {
                  select: {
                    name: true,
                    contentType: true,
                    signingProvider: true,
                  },
                },
              },
            },
          },
        });

        if (!views) {
          return res.status(404).end("Document has no views");
        }

        const users = await prisma.user.findMany({
          where: {
            teams: {
              some: {
                teamId: teamId,
              },
            },
          },
          select: {
            email: true,
          },
        });

        // Get total view count (including views after pause date for accurate count)
        const totalViewCount = await prisma.view.count({
          where: {
            documentId: docId,
            isArchived: false,
            ...scopeWhere,
          },
        });

        // Calculate hidden views due to pause (views after pause date)
        const hiddenViewsFromPause = pauseStartedAt
          ? await prisma.view.count({
              where: {
                documentId: docId,
                isArchived: false,
                ...scopeWhere,
                viewedAt: {
                  gte: pauseStartedAt,
                },
              },
            })
          : 0;

        // filter the last 20 views for free plan
        const limitedViews =
          team.plan === "free"
            ? views.slice(0, Math.max(0, LIMITS.views - offset))
            : views;

        const [counts, videoEvents] = await Promise.all([
          visitCounts(
            teamId,
            docId,
            limitedViews.map((v) => v.id),
          ),
          document.type === "video"
            ? getVideoEventsByDocument({ document_id: docId })
            : null,
        ]);
        const viewsWithDuration = await Promise.all(
          limitedViews.map(async (view) => {
            const metrics = videoEvents
              ? videoMetrics(
                  view,
                  document,
                  eventsForView(videoEvents.data, view.id),
                )
              : await documentMetrics(view, document);
            return {
              ...view,
              ...metrics,
              visitIntent: scoreVisit(
                { ...view, ...metrics },
                counts.get(view.id) ?? 1,
                intentContext.intentSettings,
              ),
              internal: users.some((user) => user.email === view.viewerEmail),
            };
          }),
        );

        // Calculate total hidden views (free plan limits + paused team filtering)
        const hiddenFromFreePlan = views.length - limitedViews.length;
        const totalHiddenViews = hiddenFromFreePlan + hiddenViewsFromPause;

        return res.status(200).json({
          ...intentContext,
          viewsWithDuration,
          hiddenViewCount: totalHiddenViews,
          totalViews: totalViewCount,
          hiddenFromPause: hiddenViewsFromPause, // Optional: to show specific pause-related hidden count
        });
      } catch (error) {
        log({
          message: `Failed to get views for document: _${docId}_. \n\n ${error} \n\n*Metadata*: \`{teamId: ${teamId}, userId: ${userId}}\``,
          type: "error",
        });
        errorhandler(error, res);
      }
    } else {
      res.setHeader("Allow", ["GET"]);
      return res.status(405).end(`Method ${req.method} Not Allowed`);
    }
  },
  { requiredPermissions: ["analytics.read"], dataroomParam: "dataroomId" },
);
