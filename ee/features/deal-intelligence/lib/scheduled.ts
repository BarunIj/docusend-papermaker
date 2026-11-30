import type { Prisma } from "@prisma/client";

import prisma from "@/lib/prisma";

import { generateIntelligenceReport, getIntelligenceDashboard } from "./server";
import { dealSettingsSchema, storedDealSettingsSchema } from "./validation";

const PAGE_SIZE = 15;
const DAY = 86_400_000;

/** UTC week keys allow a delayed scheduler to catch up without sending a second report. */
export function getReportSchedule(
  settings: ReturnType<typeof dealSettingsSchema.parse>,
  now: Date,
) {
  const cadence = settings.reports
    ? settings.reports.enabled
      ? settings.reports.cadence
      : "disabled"
    : settings.reportFrequency;
  if (cadence !== "daily" && cadence !== "weekly") return null;
  const daysSinceMonday = (now.getUTCDay() + 6) % 7;
  const since =
    cadence === "weekly"
      ? new Date(now.getTime() - daysSinceMonday * DAY)
      : now;
  return {
    period: cadence,
    dedupeKey: `report:${cadence}:${since.toISOString().slice(0, 10)}`,
  };
}

/** A continuation cursor bounds work for each scheduled invocation. */
export async function runScheduledIntelligence(
  cursor?: string,
  now = new Date(),
) {
  const rows = await prisma.dealIntelligenceSettings.findMany({
    where: cursor ? { teamId: { gt: cursor } } : undefined,
    orderBy: { teamId: "asc" },
    take: PAGE_SIZE + 1,
  });
  const results: Array<{ teamId: string; status: string }> = [];
  for (const row of rows.slice(0, PAGE_SIZE)) {
    const parsed = storedDealSettingsSchema.safeParse(row.settings);
    if (!parsed.success) {
      results.push({ teamId: row.teamId, status: "invalid-settings" });
      continue;
    }
    try {
      const config = parsed.data;
      const reportSchedule = getReportSchedule(config, now);
      const reportDue =
        reportSchedule &&
        !(await prisma.intelligenceNotification.findUnique({
          where: {
            teamId_dedupeKey: {
              teamId: row.teamId,
              dedupeKey: reportSchedule.dedupeKey,
            },
          },
          select: { id: true },
        }));
      if (!config.automation?.enabled && !reportDue) continue;
      const admin = await prisma.userTeam.findFirst({
        where: {
          teamId: row.teamId,
          status: "ACTIVE",
          blockedAt: null,
          role: { in: ["ADMIN", "MANAGER"] },
        },
        orderBy: { userId: "asc" },
        select: { userId: true },
      });
      if (!admin) {
        results.push({ teamId: row.teamId, status: "no-authorized-manager" });
        continue;
      }
      const dashboard = await getIntelligenceDashboard(row.teamId, {
        refresh: true,
        now,
        userId: admin.userId,
      });
      if (reportDue) {
        const { report } = await generateIntelligenceReport(
          row.teamId,
          {
            action: "generateReport",
            period: reportSchedule.period,
            format: "json",
          },
          { dashboard, now, allowRanking: false },
        );
        await prisma.intelligenceNotification.upsert({
          where: {
            teamId_dedupeKey: {
              teamId: row.teamId,
              dedupeKey: reportSchedule.dedupeKey,
            },
          },
          update: {},
          create: {
            teamId: row.teamId,
            kind: "intelligence_report",
            title: report.title,
            body: report.summary,
            dedupeKey: reportSchedule.dedupeKey,
            payload: JSON.parse(
              JSON.stringify({ report, internalOnly: true }),
            ) as Prisma.InputJsonValue,
          },
        });
      }
      results.push({ teamId: row.teamId, status: "processed" });
    } catch {
      results.push({ teamId: row.teamId, status: "retry-needed" });
    }
  }
  return {
    processed: results.length,
    results,
    nextCursor: rows.length > PAGE_SIZE ? rows[PAGE_SIZE - 1].teamId : null,
  };
}
