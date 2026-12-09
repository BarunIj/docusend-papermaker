import { useMemo } from "react";

import { startOfDay, subDays } from "date-fns";

import { useDataroom } from "@/lib/swr/use-dataroom";
import { useDataroomStats } from "@/lib/swr/use-dataroom-stats";

import DashboardViewsChart from "@/components/analytics/dashboard-views-chart";
import StatsCard from "@/components/datarooms/stats-card";
import AppLayout from "@/components/layouts/app";
import { TabMenu } from "@/components/tab-menu";
import { Skeleton } from "@/components/ui/skeleton";

export default function DataroomAnalyticsPage() {
  const { dataroom, loading: loadingRoom, error: roomError } = useDataroom();
  const {
    stats,
    loading: loadingStats,
    error: statsError,
  } = useDataroomStats();
  const dailyViews = useMemo(() => {
    const cutoff = startOfDay(subDays(new Date(), 29));
    const days = new Map<string, number>();
    for (const { viewedAt } of stats?.dataroomViews ?? []) {
      const timestamp = new Date(viewedAt);
      if (!Number.isFinite(timestamp.getTime()) || timestamp < cutoff) continue;
      const day = startOfDay(timestamp).toISOString();
      days.set(day, (days.get(day) ?? 0) + 1);
    }
    return [...days].map(([date, views]) => ({ date, views }));
  }, [stats?.dataroomViews]);

  return (
    <AppLayout>
      <div className="relative mx-2 mb-10 mt-4 space-y-8 px-1 sm:mx-3 md:mx-5 md:mt-5 lg:mx-7 lg:mt-8 xl:mx-10">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Analytics</h1>
          {dataroom && (
            <p className="text-sm text-muted-foreground">{dataroom.name}</p>
          )}
        </div>
        {roomError ? (
          <p role="alert" className="text-sm text-destructive">
            This data room could not be loaded.
          </p>
        ) : loadingRoom || !dataroom ? (
          <Skeleton className="h-24" />
        ) : (
          <>
            <TabMenu
              navigation={[
                {
                  label: "Analytics",
                  href: `/datarooms/${dataroom.id}/analytics`,
                  value: "analytics",
                  currentValue: "analytics",
                },
                {
                  label: "Audit Log",
                  href: `/datarooms/${dataroom.id}/analytics/audit-log`,
                  value: "audit-log",
                  currentValue: "analytics",
                },
              ]}
              className="md:hidden"
            />
            <section aria-label="All-time visit totals">
              <h2 className="mb-3 text-sm font-medium">All-time activity</h2>
              <StatsCard />
            </section>
            <section className="space-y-3 rounded-lg border p-4 sm:p-6">
              <h2 className="text-sm font-medium">
                Data room visits in the last 30 days
              </h2>
              {loadingStats ? (
                <Skeleton className="h-52" />
              ) : statsError ? (
                <p role="alert" className="text-sm text-destructive">
                  Recent visit activity could not be loaded.
                </p>
              ) : dailyViews.length ? (
                <DashboardViewsChart timeRange="30d" data={dailyViews} />
              ) : (
                <p className="text-sm text-muted-foreground">
                  No visits were recorded in the last 30 days.
                </p>
              )}
            </section>
          </>
        )}
      </div>
    </AppLayout>
  );
}
