import ErrorPage from "next/error";

import { useDataroomStats } from "@/lib/swr/use-dataroom-stats";

import StatsElement from "@/components/documents/stats-element";
import { Skeleton } from "@/components/ui/skeleton";

export default function StatsCard() {
  const { stats, loading, error } = useDataroomStats();

  if (error) {
    if (error.status === 404) return <ErrorPage statusCode={404} />;
    return (
      <p role="alert" className="text-sm text-destructive">
        Visit totals could not be loaded.
      </p>
    );
  }

  if (loading) {
    return (
      <div className="grid grid-cols-3 gap-1.5 border-foreground/5 sm:gap-2 lg:gap-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div
            className="rounded-lg border border-foreground/5 px-2 py-2 sm:px-6 sm:py-6 lg:px-8"
            key={i}
          >
            <Skeleton className="h-3 w-[85%] rounded-sm sm:h-6 sm:w-[80%]" />
            <Skeleton className="mt-2 h-6 w-8 rounded-sm sm:mt-4 sm:h-8 sm:w-9" />
          </div>
        ))}
      </div>
    );
  }

  const duration = stats?.total_duration;
  const seconds = duration == null ? null : Math.round(duration / 1000);
  const statistics = [
    {
      name: "Number of views",
      shortName: "Views",
      value: stats?.dataroomViews.length.toString() ?? "0",
      active: true,
    },
    {
      name: "Number of documents views",
      shortName: "Doc views",
      value: stats?.documentViews.length.toString() ?? "0",
      active: true,
    },
    {
      name: "Total time spent",
      shortName: "Time",
      value:
        seconds == null
          ? "Unavailable"
          : seconds < 60
            ? seconds.toString()
            : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
      unit: seconds == null ? undefined : seconds < 60 ? "seconds" : "minutes",
      active: true,
    },
  ];

  return stats ? (
    <div className="grid grid-cols-3 gap-1.5 border-foreground/5 sm:gap-2 lg:gap-3">
      {statistics.map((stat, statIdx) => (
        <StatsElement key={statIdx} stat={stat} statIdx={statIdx} />
      ))}
    </div>
  ) : null;
}
