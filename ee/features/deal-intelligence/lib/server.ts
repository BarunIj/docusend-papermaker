import { evaluateIntelligenceTriggers } from "@/ee/features/workflows/lib/intelligence";
import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";

import prisma from "@/lib/prisma";

import { buildWorkspaceAnalytics } from "../analytics/aggregate";
import { INTELLIGENCE_TRIGGERS } from "../insights/automation";
import {
  buildEngagementSummary,
  buildFollowUpDraft,
} from "../insights/reports";
import {
  DEFAULT_SCORING_PREFERENCES,
  isCurrentPage,
  resolveScoringPreferences,
  scoreEngagement,
} from "../scoring/engine";
import type {
  DocumentContext,
  EngagementEvent,
  EngagementScoreResult,
} from "../scoring/types";
import {
  buildDealActivity,
  fetchPageBatches,
  normalizeDealViews,
} from "./activity";
import {
  deliverIntelligenceActions,
  getIntelligenceWebhooks,
  webhookTargetHash,
} from "./delivery";
import { rankReportInsights } from "./report-ranking";
import {
  DEFAULT_PIPELINE_STAGES,
  type DealAction,
  csvCell,
  dealSettingsSchema,
  storedDealSettingsSchema,
} from "./validation";

export { verifiedIdentity } from "./identity";

const DAY = 86_400_000;
const json = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

export class IntelligenceRequestError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function getIntelligenceSettings(teamId: string) {
  const row = await prisma.dealIntelligenceSettings.findUnique({
    where: { teamId },
  });
  const parsed = storedDealSettingsSchema.safeParse(row?.settings ?? {});
  const { webhookAuthorizationHash, ...settings } = parsed.success
    ? parsed.data
    : {};
  const preferences = resolveScoringPreferences({
    weights: row?.weights as Record<string, number> | undefined,
    ...(settings.halfLifeDays === undefined
      ? {}
      : { halfLifeDays: settings.halfLifeDays }),
    ...(settings.followUpThreshold === undefined
      ? {}
      : { followUpThreshold: settings.followUpThreshold }),
  });
  return {
    row,
    settings,
    preferences,
    webhookAuthorizationHash,
    stages: row?.stages?.length ? row.stages : DEFAULT_PIPELINE_STAGES,
  };
}

async function assertInvestor(teamId: string, investorId: string) {
  const investor = await prisma.dealInvestor.findFirst({
    where: { id: investorId, teamId },
  });
  if (!investor) throw new IntelligenceRequestError(404, "Investor not found");
  return investor;
}

async function assertDeal(teamId: string, dealId: string) {
  const deal = await prisma.deal.findFirst({ where: { id: dealId, teamId } });
  if (!deal) throw new IntelligenceRequestError(404, "Deal not found");
  return deal;
}

async function assertAssignee(teamId: string, assigneeId?: string | null) {
  if (!assigneeId) return;
  const membership = await prisma.userTeam.findFirst({
    where: {
      teamId,
      userId: assigneeId,
      status: "ACTIVE",
      blockedAt: null,
      role: { not: "DATAROOM_MEMBER" },
    },
    select: { userId: true },
  });
  if (!membership)
    throw new IntelligenceRequestError(
      400,
      "Assignee must be an active workspace member with team access",
    );
}

export async function getIntelligenceDashboard(
  teamId: string,
  options: { refresh?: boolean; userId?: string; now?: Date } = {},
) {
  const now = options.now ?? new Date();
  const { settings, preferences, stages } =
    await getIntelligenceSettings(teamId);
  const since = new Date(now.getTime() - preferences.lookbackDays * DAY);
  const [views, documents, workspaceMembers, rooms, deals, storedInvestors] =
    await Promise.all([
      prisma.view.findMany({
        where: {
          isArchived: false,
          viewedAt: { gte: since, lte: now },
          link: { teamId },
          OR: [{ teamId }, { teamId: null }],
        },
        select: {
          id: true,
          documentId: true,
          dataroomId: true,
          dataroomViewId: true,
          viewerEmail: true,
          viewerName: true,
          verified: true,
          viewedAt: true,
          downloadedAt: true,
          viewer: { select: { id: true, teamId: true, email: true } },
        },
        orderBy: [{ viewedAt: "desc" }, { id: "desc" }],
        take: 10_001,
      }),
      prisma.document.findMany({
        where: { teamId },
        select: {
          id: true,
          name: true,
          numPages: true,
          versions: {
            where: { isPrimary: true },
            take: 1,
            select: { numPages: true, versionNumber: true },
          },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 5_001,
      }),
      prisma.userTeam.findMany({
        where: { teamId, status: "ACTIVE", blockedAt: null },
        select: {
          userId: true,
          role: true,
          user: { select: { name: true, email: true } },
        },
      }),
      prisma.dataroom.findMany({
        where: { teamId },
        select: {
          id: true,
          name: true,
          diligenceAudits: {
            where: { teamId },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: {
              id: true,
              status: true,
              progress: true,
              completedAt: true,
            },
          },
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: 1_001,
      }),
      prisma.deal.findMany({
        where: { teamId },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: 501,
      }),
      prisma.dealInvestor.findMany({
        where: { teamId },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: 501,
      }),
    ]);
  const limited =
    views.length > 10_000 ||
    documents.length > 5_000 ||
    rooms.length > 1_000 ||
    storedInvestors.length > 500 ||
    deals.length > 500;
  const members = workspaceMembers.filter(
    (member) => member.role !== "DATAROOM_MEMBER",
  );
  const roomById = new Map(
    rooms.slice(0, 1_000).map((room) => [room.id, room]),
  );
  const contexts: DocumentContext[] = documents
    .slice(0, 5_000)
    .map((document) => ({
      id: document.id,
      name: document.name,
      pageCount: document.versions[0]?.numPages ?? document.numPages,
      versionNumber: document.versions[0]?.versionNumber,
      importantPages: settings.importantPages?.[document.id],
    }));
  const contextById = new Map(
    contexts.map((document) => [document.id, document]),
  );
  const scopedViews = views
    .slice(0, 10_000)
    .filter(
      (view) =>
        (!view.documentId || contextById.has(view.documentId)) &&
        (!view.dataroomId || roomById.has(view.dataroomId)) &&
        (view.documentId || view.dataroomId),
    );
  const memberEmails = new Set(
    workspaceMembers.flatMap((member) =>
      member.user.email ? [member.user.email.trim().toLowerCase()] : [],
    ),
  );
  const normalized = normalizeDealViews(scopedViews, teamId, memberEmails);
  const pageData = await fetchPageBatches({
    teamId,
    views: normalized,
    since,
    now,
  });
  const workspace = buildDealActivity({
    teamId,
    views: normalized,
    pageEvents: pageData.events,
    documents: contexts,
    preferences,
    now,
  });
  const storedByEmail = new Map(
    storedInvestors
      .slice(0, 500)
      .flatMap((investor) =>
        investor.email ? [[investor.email, investor] as const] : [],
      ),
  );
  // Always reserve the first slots for existing pipeline records, including inactive investors.
  const identities = new Set([
    ...storedByEmail.keys(),
    ...workspace.verifiedViews.keys(),
  ]);
  const identityLimit = identities.size > 500;
  const complete = pageData.complete && !limited && !identityLimit;
  const investors = [];
  const previousById = new Map<string, EngagementScoreResult>();
  const eventsById = new Map<string, EngagementEvent[]>();
  for (const email of [...identities].slice(0, 500)) {
    const visits = workspace.verifiedViews.get(email) ?? [];
    const first = visits[0];
    const existing = storedByEmail.get(email);
    if (!existing && (!options.refresh || !first)) continue;
    const investor =
      existing ??
      (await prisma.dealInvestor.upsert({
        where: { teamId_email: { teamId, email } },
        update: {},
        create: {
          teamId,
          email,
          viewerId: first.viewer?.id ?? null,
          displayName: first.viewerName,
          stage: stages[0],
        },
      }));
    const events = workspace.verifiedEvents.get(email) ?? [];
    const investorDocuments = [
      ...new Set(
        events.flatMap((event) => (event.documentId ? [event.documentId] : [])),
      ),
    ].flatMap((id) => contextById.get(id) ?? []);
    const result = scoreEngagement({
      teamId,
      events,
      documents: investorDocuments,
      now,
      preferences,
      analyticsComplete: complete,
    });
    if (options.refresh) {
      const fingerprint = createHash("sha256")
        .update(
          JSON.stringify({
            events: events.map((event) => [
              event.id,
              event.sessionId,
              event.documentId,
              event.dataroomId,
              event.occurredAt,
              event.kind,
              event.pageNumber,
              event.versionNumber,
              event.activeDurationMs,
            ]),
            documents: [...investorDocuments].sort((a, b) =>
              a.id.localeCompare(b.id),
            ),
            preferences,
            complete,
            day: now.toISOString().slice(0, 10),
          }),
        )
        .digest("hex");
      const previous = await prisma.engagementScoreSnapshot.findFirst({
        where: {
          teamId,
          investorId: investor.id,
          fingerprint: { not: fingerprint },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { result: true },
      });
      if (previous)
        previousById.set(
          investor.id,
          previous.result as unknown as EngagementScoreResult,
        );
      eventsById.set(
        investor.id,
        events.filter(
          (event) =>
            event.kind !== "page" ||
            isCurrentPage(event, contextById.get(event.documentId ?? "")),
        ),
      );
      await prisma.engagementScoreSnapshot.upsert({
        where: {
          investorId_fingerprint: { investorId: investor.id, fingerprint },
        },
        update: {},
        create: {
          teamId,
          investorId: investor.id,
          score: result.score,
          confidence: result.confidence,
          result: json(result),
          fingerprint,
        },
      });
    }
    const individualDocuments = investorDocuments.map((document) => {
      const docResult = scoreEngagement({
        teamId,
        events: events.filter((event) => event.documentId === document.id),
        documents: [document],
        now,
        preferences,
        analyticsComplete: complete,
      });
      return {
        id: document.id,
        name: document.name ?? document.id,
        views: docResult.metrics.sessions,
        completion: docResult.metrics.completionPercentage,
        durationSeconds:
          docResult.metrics.activeDurationMs === null
            ? null
            : docResult.metrics.activeDurationMs / 1000,
      };
    });
    investors.push({
      ...investor,
      score: result.score,
      confidence: result.confidence,
      dataCoverage: result.dataCoverage,
      factors: result.factors.map((factor) => ({
        name: factor.label,
        value: factor.value,
        contribution: factor.points,
        explanation: factor.explanation,
        key: factor.key,
      })),
      explanations: result.explanation,
      exclusions: result.exclusions,
      views: result.metrics.sessions,
      repeatVisits: result.metrics.repeatVisits,
      totalDuration:
        result.metrics.activeDurationMs === null
          ? null
          : result.metrics.activeDurationMs / 1000,
      completion: result.metrics.completionPercentage,
      lastViewedAt: result.metrics.latestActivityAt,
      firstViewedAt: result.metrics.firstActivityAt,
      documents: individualDocuments,
      dataroomIds: [
        ...new Set(
          events.flatMap((event) =>
            event.dataroomId ? [event.dataroomId] : [],
          ),
        ),
      ],
      timeline: visits.slice(0, 100).map((view) => ({
        id: view.id,
        type: "visit",
        at: view.viewedAt.toISOString(),
        title: view.documentId
          ? `Viewed ${contextById.get(view.documentId)?.name ?? "document"}`
          : `Visited ${roomById.get(view.dataroomId ?? "")?.name ?? "data room"}`,
        documentId: view.documentId,
      })),
      evidence: result,
      verified: true,
    });
  }
  const investorIds = investors.map((investor) => investor.id);
  const [notes, tasks, snapshots, participants, webhooks] = await Promise.all([
    prisma.investorNote.findMany({
      where: { teamId, investorId: { in: investorIds } },
      orderBy: { createdAt: "desc" },
      take: 2000,
    }),
    prisma.followUpTask.findMany({
      where: { teamId },
      orderBy: { createdAt: "desc" },
      take: 2000,
    }),
    prisma.engagementScoreSnapshot.findMany({
      where: { teamId, investorId: { in: investorIds } },
      orderBy: { createdAt: "desc" },
      take: 5000,
      select: {
        investorId: true,
        score: true,
        confidence: true,
        createdAt: true,
      },
    }),
    prisma.dealParticipant.findMany({
      where: { teamId, dealId: { in: deals.map((deal) => deal.id) } },
      select: { dealId: true, investorId: true },
    }),
    getIntelligenceWebhooks(teamId),
  ]);
  if (options.refresh)
    await runIntelligenceAutomations({
      teamId,
      settings,
      investors,
      tasks,
      now,
      userId: options.userId ?? "intelligence-automation",
      previousById,
      eventsById,
    });
  const notifications = await prisma.intelligenceNotification.findMany({
    where: { teamId },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  const enrichedInvestors = investors.map((investor) => ({
    ...investor,
    notes: notes
      .filter((note) => note.investorId === investor.id)
      .map((note) => ({
        ...note,
        authorName:
          members.find((member) => member.userId === note.authorId)?.user
            .name ?? "Workspace member",
      })),
    followUps: tasks.filter((task) => task.investorId === investor.id),
    scoreHistory: snapshots
      .filter((snapshot) => snapshot.investorId === investor.id)
      .slice(0, 90)
      .reverse(),
    dealIds: participants
      .filter((participant) => participant.investorId === investor.id)
      .map((participant) => participant.dealId),
  }));
  const analytics = buildWorkspaceAnalytics({
    teamId,
    events: workspace.events,
    documents: contexts,
    preferences,
    now,
    identifiedSessionIds: workspace.verifiedSessions,
    identifiedSessionOwners: workspace.verifiedSessionOwners,
    profiles: investors.map((investor) => ({
      id: investor.id,
      email: investor.email ?? "",
      name: investor.displayName,
      verified: true,
      score: investor.evidence,
      followUpStatus: investor.stage === stages.at(-1) ? "COMPLETED" : null,
    })),
  });
  const completions = new Map<string, { total: number; count: number }>();
  for (const investor of investors) {
    for (const document of investor.documents) {
      if (document.completion === null) continue;
      const summary = completions.get(document.id) ?? { total: 0, count: 0 };
      summary.total += document.completion;
      summary.count++;
      completions.set(document.id, summary);
    }
  }
  const documentMetrics = analytics.mostViewedDocuments.map((document) => {
    const completion = completions.get(document.documentId);
    return {
      id: document.documentId,
      name: document.name,
      views: document.sessions,
      completion: completion ? completion.total / completion.count : null,
      durationSeconds:
        document.activeDurationMs === null
          ? null
          : document.activeDurationMs / 1000,
    };
  });
  const dayStats = new Map(
    analytics.activityTrend.map((entry) => [entry.date, entry]),
  );
  const trends = Array.from({ length: 30 }, (_, offset) => {
    const date = new Date(now.getTime() - (29 - offset) * DAY)
      .toISOString()
      .slice(0, 10);
    const day = dayStats.get(date);
    const latestByInvestor = new Map<string, number>();
    for (const snapshot of snapshots) {
      if (
        snapshot.score !== null &&
        snapshot.createdAt.toISOString().startsWith(date) &&
        !latestByInvestor.has(snapshot.investorId)
      )
        latestByInvestor.set(snapshot.investorId, snapshot.score);
    }
    return {
      date,
      views: day?.sessions ?? 0,
      investors: day?.identifiedViewers ?? 0,
      score: latestByInvestor.size
        ? [...latestByInvestor.values()].reduce(
            (sum, value) => sum + value,
            0,
          ) / latestByInvestor.size
        : null,
    };
  });
  const limitation =
    pageData.error ??
    (limited || identityLimit
      ? "The most recent activity and pipeline records are shown. This workspace exceeds the dashboard query limits."
      : null);
  return {
    investors: enrichedInvestors,
    stages,
    metrics: {
      totalInvestors: investors.length,
      totalIdentifiedViewers: workspace.verifiedViews.size,
      activeInvestors: analytics.activeInvestors,
      highEngagement: analytics.highEngagementViewers,
      recentlyEngaged: analytics.recentlyEngagedViewers,
      followUpCandidates: analytics.followUpCandidates,
      averageCompletion: analytics.averageCompletionPercentage,
      totalViews: analytics.totalSessions,
      anonymousViews: workspace.anonymousSessions,
      unverifiedViews: workspace.unverifiedSessions,
    },
    documents: documentMetrics,
    trends,
    insights: buildWorkspaceInsights(enrichedInvestors, documentMetrics),
    engagementDistribution: analytics.engagementDistribution,
    mostViewedPages: analytics.mostViewedPages.map((page) => ({
      ...page,
      documentName:
        contextById.get(page.documentId)?.name ?? "Untitled document",
    })),
    dataroomActivity: analytics.dataroomActivity.map((activity) => ({
      ...activity,
      name: roomById.get(activity.dataroomId)?.name ?? "Data room",
    })),
    settings: { weights: preferences.weights, stages, settings, ...settings },
    members: members.map((member) => ({
      id: member.userId,
      name: member.user.name ?? member.user.email,
      email: member.user.email,
      role: member.role,
    })),
    datarooms: [...roomById.values()].map(({ id, name }) => ({ id, name })),
    deals: deals.slice(0, 500).map((deal) => ({
      ...deal,
      investorIds: participants
        .filter((participant) => participant.dealId === deal.id)
        .map((participant) => participant.investorId),
      audit: deal.dataroomId
        ? (roomById.get(deal.dataroomId)?.diligenceAudits[0] ?? null)
        : null,
    })),
    notifications,
    followUps: tasks,
    webhooks: webhooks.map(({ id, name }) => ({ id, name })),
    analytics: {
      available: pageData.available,
      complete,
      limitation,
      since: since.toISOString(),
      until: now.toISOString(),
    },
  };
}

function buildWorkspaceInsights(
  investors: Array<{ id: string; repeatVisits: number }>,
  documents: Array<{
    id: string;
    name: string;
    views: number;
    completion: number | null;
  }>,
) {
  const insights: Array<{
    id: string;
    title: string;
    body: string;
    evidence: string[];
    suggestedAction?: string;
  }> = [];
  const top = documents.find((document) => document.views > 0);
  if (top)
    insights.push({
      id: "most-viewed",
      title: "Most viewed document",
      body: `${top.name} received ${top.views} viewing sessions in the selected period.`,
      evidence: [top.id],
      suggestedAction:
        "Review the sections receiving attention before following up.",
    });
  const returning = investors.filter((investor) => investor.repeatVisits > 0);
  if (returning.length)
    insights.push({
      id: "returning",
      title: "Verified viewers returned",
      body: `${returning.length} verified viewers have repeat visits. Repeated activity does not establish investment intention.`,
      evidence: returning.map((investor) => investor.id),
      suggestedAction:
        "Review their activity and decide whether a personal follow-up is appropriate.",
    });
  const low = documents.filter(
    (document) =>
      document.completion !== null &&
      document.completion < 40 &&
      document.views > 0,
  );
  if (low.length)
    insights.push({
      id: "low-completion",
      title: "Documents with limited completion",
      body: `${low.length} documents have observed average completion below 40%. Missing telemetry and document length may affect this metric.`,
      evidence: low.map((document) => document.id),
      suggestedAction: "Review document clarity and available page evidence.",
    });
  return insights;
}

type AutomationInvestor = {
  id: string;
  email: string | null;
  displayName: string | null;
  score: number | null;
  views: number;
  repeatVisits: number;
  totalDuration: number | null;
  completion: number | null;
  lastViewedAt: string | null;
  followUpAt: Date | null;
  assigneeId: string | null;
  evidence: EngagementScoreResult;
};
async function runIntelligenceAutomations({
  teamId,
  settings,
  investors,
  tasks,
  now,
  userId,
  previousById,
  eventsById,
}: {
  teamId: string;
  settings: ReturnType<typeof dealSettingsSchema.parse>;
  investors: AutomationInvestor[];
  tasks: Array<{
    id: string;
    investorId: string | null;
    dueAt: Date | null;
    completedAt: Date | null;
  }>;
  now: Date;
  userId: string;
  previousById: Map<string, EngagementScoreResult>;
  eventsById: Map<string, EngagementEvent[]>;
}) {
  const automation = settings.automation;
  if (!automation?.enabled) return;
  const day = now.toISOString().slice(0, 10);
  const dailyNotifications = {
    teamId,
    kind: { in: [...INTELLIGENCE_TRIGGERS] },
    createdAt: { gte: new Date(`${day}T00:00:00Z`) },
  };
  let sent = await prisma.intelligenceNotification.count({
    where: dailyNotifications,
  });
  for (const investor of investors) {
    if (sent >= automation.maxNotificationsPerDay) break;
    const dueDates = tasks.flatMap((task) =>
      task.investorId === investor.id && !task.completedAt && task.dueAt
        ? [task.dueAt]
        : [],
    );
    if (investor.followUpAt) dueDates.push(investor.followUpAt);
    const followUpAt = dueDates.reduce<Date | null>(
      (earliest, due) => (!earliest || due < earliest ? due : earliest),
      null,
    );
    const latestNotification = await prisma.intelligenceNotification.findFirst({
      where: {
        teamId,
        investorId: investor.id,
        kind: { in: [...INTELLIGENCE_TRIGGERS] },
      },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    const intents = evaluateIntelligenceTriggers({
      current: investor.evidence,
      previous: previousById.get(investor.id),
      events: eventsById.get(investor.id),
      followUpAt,
      now,
      notifiedToday: sent,
      lastNotifiedAt: latestNotification?.createdAt,
      config: automation,
    });
    const hasOpenTask = tasks.some(
      (t) => t.investorId === investor.id && !t.completedAt,
    );
    for (const intent of intents.matches) {
      const kind = intent.trigger;
      if (sent >= automation.maxNotificationsPerDay) break;
      const key = `${investor.id}:${intent.dedupKey}`;
      const existing = await prisma.intelligenceNotification.findUnique({
        where: { teamId_dedupeKey: { teamId, dedupeKey: key } },
      });
      if (existing) continue;
      const title = kind
        .replace(/_/g, " ")
        .replace(/^./, (c) => c.toUpperCase());
      const draft = automation.actions.includes("email_draft")
        ? {
            ...buildFollowUpDraft({
              name: investor.displayName,
              score: investor.evidence,
            }),
            approvalRequired: true,
          }
        : null;
      const claimed = await prisma
        .$transaction(async (tx) => {
          // Serialize quota and task checks across replicas for this workspace.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`intelligence:${teamId}`}))`;
          const delivered = await tx.intelligenceNotification.count({
            where: dailyNotifications,
          });
          if (delivered >= automation.maxNotificationsPerDay) return null;
          if (
            await tx.intelligenceNotification.findFirst({
              where: {
                teamId,
                investorId: investor.id,
                kind: { in: [...INTELLIGENCE_TRIGGERS] },
                createdAt: { gt: new Date(now.getTime() - 3_600_000) },
              },
              select: { id: true },
            })
          )
            return null;
          if (
            await tx.intelligenceNotification.findUnique({
              where: { teamId_dedupeKey: { teamId, dedupeKey: key } },
            })
          )
            return null;
          // Unique dedupe key protects concurrent refreshes; all actions roll back together.
          const notification = await tx.intelligenceNotification.create({
            data: {
              teamId,
              investorId: investor.id,
              kind,
              title,
              body: `${investor.displayName ?? investor.email ?? "Verified viewer"}: ${investor.views} sessions; score ${investor.score ?? "unavailable"}.`,
              dedupeKey: key,
              payload: json({
                investorId: investor.id,
                score: investor.score,
                actions: automation.actions,
                emailDraft: draft,
                internalOnly: true,
              }),
            },
          });
          if (
            automation.actions.includes("follow_up") &&
            !hasOpenTask &&
            !(await tx.followUpTask.findFirst({
              where: { teamId, investorId: investor.id, completedAt: null },
              select: { id: true },
            }))
          )
            await tx.followUpTask.create({
              data: {
                teamId,
                investorId: investor.id,
                title: `Review ${title.toLowerCase()} for ${investor.displayName ?? investor.email ?? "viewer"}`,
                dueAt: new Date(now.getTime() + DAY),
                createdById: userId,
              },
            });
          return notification;
        })
        .catch((error) => {
          if (
            !(
              error instanceof Error &&
              "code" in error &&
              error.code === "P2002"
            )
          )
            throw error;
          return null;
        });
      if (!claimed) continue;
      sent++;
      if (
        automation.externalActionsApproved &&
        automation.actions.some(
          (action) =>
            action === "email_notification" || action === "authorized_webhook",
        )
      ) {
        const delivery = await deliverIntelligenceActions({
          teamId,
          eventId: claimed.id,
          trigger: kind,
          assigneeId: investor.assigneeId,
          actions: automation.actions,
          occurredAt: now,
        }).catch(() => ({ status: "failed" }));
        await prisma.intelligenceNotification.update({
          where: { id: claimed.id, teamId },
          data: {
            payload: json({
              ...(claimed.payload as Record<string, unknown>),
              delivery,
            }),
          },
        });
      }
      break;
    }
  }
}

export async function performDealAction(
  teamId: string,
  userId: string,
  action: Exclude<DealAction, { action: "generateReport" }>,
) {
  if (action.action === "refresh")
    return getIntelligenceDashboard(teamId, { refresh: true, userId });
  const {
    stages,
    settings: priorSettings,
    preferences,
    webhookAuthorizationHash,
  } = await getIntelligenceSettings(teamId);
  if (action.action === "createDeal") {
    if (
      action.dataroomId &&
      !(await prisma.dataroom.findFirst({
        where: { id: action.dataroomId, teamId },
        select: { id: true },
      }))
    )
      throw new IntelligenceRequestError(404, "Data room not found");
    for (const investorId of action.investorIds)
      await assertInvestor(teamId, investorId);
    return prisma.$transaction(async (tx) => {
      const deal = await tx.deal.create({
        data: {
          teamId,
          title: action.title,
          description: action.description,
          dataroomId: action.dataroomId,
          stage: stages[0],
          createdById: userId,
        },
      });
      await tx.dealParticipant.createMany({
        data: [...new Set(action.investorIds)].map((investorId) => ({
          teamId,
          dealId: deal.id,
          investorId,
        })),
        skipDuplicates: true,
      });
      return deal;
    });
  }
  if (action.action === "updateDeal") {
    await assertDeal(teamId, action.dealId);
    if (action.stage && !stages.includes(action.stage))
      throw new IntelligenceRequestError(400, "Unknown pipeline stage");
    for (const investorId of action.investorIds ?? [])
      await assertInvestor(teamId, investorId);
    return prisma.$transaction(async (tx) => {
      const deal = await tx.deal.update({
        where: { id: action.dealId, teamId },
        data: {
          title: action.title,
          description: action.description,
          stage: action.stage,
        },
      });
      if (action.investorIds) {
        await tx.dealParticipant.deleteMany({
          where: { teamId, dealId: action.dealId },
        });
        await tx.dealParticipant.createMany({
          data: [...new Set(action.investorIds)].map((investorId) => ({
            teamId,
            dealId: action.dealId,
            investorId,
          })),
          skipDuplicates: true,
        });
      }
      return deal;
    });
  }
  if (action.action === "updateInvestor") {
    await assertInvestor(teamId, action.investorId);
    await assertAssignee(teamId, action.assigneeId);
    if (action.stage && !stages.includes(action.stage))
      throw new IntelligenceRequestError(400, "Unknown pipeline stage");
    return prisma.dealInvestor.update({
      where: { id: action.investorId, teamId },
      data: {
        stage: action.stage,
        tags: action.tags,
        assigneeId: action.assigneeId,
        followUpAt:
          action.followUpAt === undefined
            ? undefined
            : action.followUpAt
              ? new Date(action.followUpAt)
              : null,
        displayName: action.displayName,
      },
    });
  }
  if (action.action === "addNote") {
    await assertInvestor(teamId, action.investorId);
    return prisma.investorNote.create({
      data: {
        teamId,
        investorId: action.investorId,
        authorId: userId,
        body: action.body,
      },
    });
  }
  if (action.action === "createFollowUp") {
    if (action.investorId) await assertInvestor(teamId, action.investorId);
    if (action.dealId) await assertDeal(teamId, action.dealId);
    await assertAssignee(teamId, action.assigneeId);
    return prisma.followUpTask.create({
      data: {
        teamId,
        investorId: action.investorId,
        dealId: action.dealId,
        title: action.title,
        dueAt: action.dueAt ? new Date(action.dueAt) : null,
        assigneeId: action.assigneeId,
        createdById: userId,
      },
    });
  }
  if (action.action === "updateFollowUp") {
    if (
      !(await prisma.followUpTask.findFirst({
        where: { id: action.taskId, teamId },
        select: { id: true },
      }))
    )
      throw new IntelligenceRequestError(404, "Follow-up not found");
    return prisma.followUpTask.update({
      where: { id: action.taskId, teamId },
      data: { completedAt: action.completed ? new Date() : null },
    });
  }
  if (action.action === "updateSettings") {
    if (
      action.weights &&
      Object.keys(action.weights).some(
        (k) => !(k in DEFAULT_SCORING_PREFERENCES.weights),
      )
    )
      throw new IntelligenceRequestError(400, "Unknown scoring weight");
    const nextWeights = action.weights
      ? { ...preferences.weights, ...action.weights }
      : undefined;
    if (nextWeights) resolveScoringPreferences({ weights: nextWeights });
    if (action.stages) {
      const used = await prisma.dealInvestor.findMany({
        where: { teamId, stage: { notIn: action.stages } },
        select: { id: true },
        take: 1,
      });
      const usedDeals = await prisma.deal.findMany({
        where: { teamId, stage: { notIn: action.stages } },
        select: { id: true },
        take: 1,
      });
      if (used.length || usedDeals.length)
        throw new IntelligenceRequestError(
          409,
          "Move existing investors and deals before removing their stage",
        );
    }
    let authorizedTarget = webhookAuthorizationHash;
    if (action.settings?.automation) {
      const automation = action.settings.automation;
      authorizedTarget = undefined;
      if (
        automation.enabled &&
        automation.actions.includes("authorized_webhook")
      ) {
        const webhook = (await getIntelligenceWebhooks(teamId)).find(
          (item) => item.id === automation.webhookId,
        );
        if (!webhook)
          throw new IntelligenceRequestError(
            400,
            "Choose a current HTTPS webhook from this workspace.",
          );
        authorizedTarget = webhookTargetHash(webhook);
      }
    }
    const nextSettings = {
      ...priorSettings,
      ...action.settings,
      ...(authorizedTarget
        ? { webhookAuthorizationHash: authorizedTarget }
        : {}),
    };
    if (action.settings?.reportFrequency !== undefined) {
      const cadence = action.settings.reportFrequency;
      nextSettings.reports =
        cadence === "manual"
          ? { enabled: false, cadence: "disabled" }
          : { enabled: true, cadence };
    }
    return prisma.dealIntelligenceSettings.upsert({
      where: { teamId },
      update: {
        weights: nextWeights ? json(nextWeights) : undefined,
        stages: action.stages,
        settings: action.settings ? json(nextSettings) : undefined,
      },
      create: {
        teamId,
        weights: json(nextWeights ?? DEFAULT_SCORING_PREFERENCES.weights),
        stages: action.stages ?? stages,
        settings: json(nextSettings),
      },
      select: { teamId: true, weights: true, stages: true, updatedAt: true },
    });
  }
  if (
    !(await prisma.intelligenceNotification.findFirst({
      where: { id: action.notificationId, teamId },
      select: { id: true },
    }))
  )
    throw new IntelligenceRequestError(404, "Notification not found");
  return prisma.intelligenceNotification.update({
    where: { id: action.notificationId, teamId },
    data: { readAt: new Date() },
  });
}

export async function generateIntelligenceReport(
  teamId: string,
  action: Extract<DealAction, { action: "generateReport" }>,
  options: {
    dashboard?: Awaited<ReturnType<typeof getIntelligenceDashboard>>;
    now?: Date;
    allowRanking?: boolean;
  } = {},
) {
  if (action.investorId) await assertInvestor(teamId, action.investorId);
  const dashboard =
    options.dashboard ?? (await getIntelligenceDashboard(teamId));
  const now = options.now ?? new Date();
  const since = now.getTime() - (action.period === "daily" ? 1 : 7) * DAY;
  const investors = dashboard.investors.filter(
    (investor) => !action.investorId || investor.id === action.investorId,
  );
  const active = investors.filter(
    (investor) =>
      investor.lastViewedAt &&
      new Date(investor.lastViewedAt).getTime() >= since,
  );
  const selected = action.investorId ? investors : active;
  const individual = action.investorId ? investors[0] : undefined;
  const insights = selected.flatMap(
    (investor) =>
      buildEngagementSummary({
        name: investor.displayName ?? investor.email,
        score: investor.evidence,
      }).insights,
  );
  const ranked = await rankReportInsights(
    insights,
    action.format === "json" &&
      options.allowRanking !== false &&
      dashboard.settings.externalAIEnabled === true,
  );
  const report = {
    title: `${action.period === "daily" ? "Daily" : "Weekly"} engagement intelligence`,
    generatedAt: now.toISOString(),
    period: action.period,
    summary: `${active.length} verified viewers were active in this reporting period. Engagement reflects observed behavior and does not establish investment intention.`,
    insights: ranked.insights,
    insightRanking: ranked.source,
    investors: selected.map((investor) => ({
      id: investor.id,
      name: investor.displayName ?? investor.email,
      score: investor.score,
      confidence: investor.confidence,
      sessions: investor.views,
      repeatVisits: investor.repeatVisits,
      completion: investor.completion,
      lastViewedAt: investor.lastViewedAt,
      documents: investor.documents,
    })),
    emailDraft: individual
      ? {
          ...buildFollowUpDraft({
            name: individual.displayName,
            score: individual.evidence,
            documentNames: individual.documents.map(
              (document) => document.name,
            ),
          }),
          approvalRequired: true,
        }
      : undefined,
    limitations: [
      "Only verified identities are included. Anonymous activity is not assigned to individuals.",
      "Scores summarize the configured analytics lookback period. The activity count uses the selected daily or weekly period.",
      dashboard.analytics.limitation,
    ].filter(Boolean),
  };
  if (action.format === "csv") {
    const rows = [
      [
        "Viewer",
        "Score",
        "Confidence",
        "Sessions",
        "Repeat visits",
        "Completion percent",
        "Last activity",
      ],
      ...report.investors.map((investor) => [
        investor.name,
        investor.score,
        investor.confidence,
        investor.sessions,
        investor.repeatVisits,
        investor.completion,
        investor.lastViewedAt,
      ]),
    ];
    return {
      report,
      csv: rows.map((row) => row.map(csvCell).join(",")).join("\r\n"),
    };
  }
  return { report };
}
