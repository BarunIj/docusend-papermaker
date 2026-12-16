import { isTeamPaused } from "@/ee/features/billing/cancellation/lib/is-team-paused";

import { newId } from "@/lib/id-helper";
import prisma from "@/lib/prisma";
import { getVideoEventsByView } from "@/lib/tinybird";
import { publishWebhookEventToQStash } from "@/lib/webhook/send-webhooks";
import { leadHotWebhookSchema } from "@/lib/zod/schemas/webhooks";

import { buildHotLeadFollowUpDraft } from "./intent-scoring";
import { visitCounts } from "./visit-counts";
import { defaultIntentSettings, scoreVisit } from "./visit-intent";
import { documentMetrics, videoMetrics } from "./visit-metrics";

// Only a stored view ID crosses the job boundary. Resolve ownership, recipients,
// settings and analytics again here, including on every retry.
export async function dispatchHotLeadAlert(viewId: string) {
  const view = await prisma.view.findUnique({
    where: { id: viewId, isArchived: false, viewType: "DOCUMENT_VIEW" },
    select: {
      id: true,
      viewedAt: true,
      viewerName: true,
      viewerEmail: true,
      verified: true,
      downloadedAt: true,
      linkId: true,
      teamId: true,
      dataroomId: true,
      hotLeadAlert: { select: { pendingWebhookIds: true } },
      link: {
        select: {
          teamId: true,
          documentId: true,
          dataroomId: true,
          linkType: true,
          isArchived: true,
          deletedAt: true,
          expiresAt: true,
        },
      },
      dataroom: { select: { teamId: true } },
      document: {
        select: {
          id: true,
          teamId: true,
          name: true,
          type: true,
          numPages: true,
          intentSettings: true,
          versions: {
            orderBy: { createdAt: "desc" },
            select: {
              versionNumber: true,
              createdAt: true,
              numPages: true,
              length: true,
            },
          },
        },
      },
      team: {
        select: {
          plan: true,
          pausedAt: true,
          pauseStartsAt: true,
          pauseEndsAt: true,
          webhooks: {
            where: { triggers: { array_contains: ["lead.hot"] } },
            select: { pId: true, url: true, secret: true },
          },
        },
      },
    },
  });
  if (!view?.teamId || !view.document || !view.team) return 0;
  const { team, teamId, link, document, dataroomId } = view;
  if (
    document.teamId !== teamId ||
    link.teamId !== teamId ||
    link.isArchived ||
    link.deletedAt ||
    (link.expiresAt && link.expiresAt <= new Date()) ||
    !team.webhooks.length ||
    ["free", "pro"].includes(team.plan) ||
    isTeamPaused(team) ||
    view.hotLeadAlert?.pendingWebhookIds.length === 0
  )
    return 0;

  if (dataroomId) {
    if (
      link.linkType !== "DATAROOM_LINK" ||
      link.dataroomId !== dataroomId ||
      view.dataroom?.teamId !== teamId
    )
      return 0;
    const member = await prisma.dataroomDocument.findFirst({
      where: { documentId: document.id, dataroomId },
      select: { id: true },
    });
    if (!member) return 0;
  } else if (
    link.linkType !== "DOCUMENT_LINK" ||
    link.documentId !== document.id
  ) {
    return 0;
  }

  if (!view.hotLeadAlert) {
    const [counts, metrics] = await Promise.all([
      visitCounts(teamId, document.id, [viewId]),
      document.type === "video"
        ? getVideoEventsByView({
            document_id: document.id,
            view_id: viewId,
          }).then(({ data }) => videoMetrics(view, document, data))
        : documentMetrics(view, document),
    ]);
    const { intent, topPages } = scoreVisit(
      { ...view, ...metrics },
      counts.get(viewId) ?? 1,
      document.intentSettings ?? defaultIntentSettings,
    );
    if (!intent.isHotLead) return 0;

    // Concurrent page and download events compete for one durable crossing.
    await prisma.hotLeadAlert.createMany({
      data: [
        {
          viewId,
          eventId: newId("webhookEvent"),
          intent: { ...intent, breakdown: { ...intent.breakdown } },
          topPages,
          pendingWebhookIds: team.webhooks.map((w) => w.pId),
        },
      ],
      skipDuplicates: true,
    });
  }

  // Do not hold a database transaction open during network requests. A crashed
  // worker's lease expires, and QStash deduplicates by event and destination.
  const leaseUntil = new Date(Date.now() + 60_000);
  const lease = await prisma.hotLeadAlert.updateMany({
    where: {
      viewId,
      pendingWebhookIds: { isEmpty: false },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
    },
    data: { leaseUntil },
  });
  if (!lease.count) {
    // A retry after an interrupted worker must not report success while its
    // previous lease is still live. Trigger will retry past the lease timeout.
    if (view.hotLeadAlert?.pendingWebhookIds.length) {
      const waiting = await prisma.hotLeadAlert.count({
        where: { viewId, pendingWebhookIds: { isEmpty: false } },
      });
      if (waiting) throw new Error("Hot lead delivery is already in progress");
    }
    return 0;
  }
  const alert = await prisma.hotLeadAlert.findUniqueOrThrow({
    where: { viewId },
  });
  const pending = team.webhooks.filter((w) =>
    alert.pendingWebhookIds.includes(w.pId),
  );
  const intent = leadHotWebhookSchema.shape.data.shape.intent.parse(
    alert.intent,
  );
  const payload = leadHotWebhookSchema.parse({
    id: alert.eventId,
    createdAt: alert.createdAt.toISOString(),
    event: "lead.hot",
    data: {
      view: {
        viewId,
        viewedAt: view.viewedAt.toISOString(),
        email: view.viewerEmail,
        emailVerified: view.verified,
      },
      link: { id: view.linkId, teamId, documentId: document.id, dataroomId },
      documentName: document.name,
      intent,
      topPages: alert.topPages,
      followUpDraft: buildHotLeadFollowUpDraft({
        viewerName: view.viewerName,
        viewerEmail: view.viewerEmail,
        documentName: document.name,
        score: intent.score,
        topPages: alert.topPages,
      }),
    },
  });
  const results = await Promise.allSettled(
    pending.map((webhook) => publishWebhookEventToQStash({ webhook, payload })),
  );
  const failed = pending.filter((_, i) => {
    const result = results[i];
    return result.status === "rejected" || !result.value.messageId;
  });
  await prisma.hotLeadAlert.updateMany({
    where: { viewId, leaseUntil },
    data: { pendingWebhookIds: failed.map((w) => w.pId), leaseUntil: null },
  });
  if (failed.length)
    throw new Error("Failed to enqueue one or more hot lead webhooks");
  return pending.length;
}
