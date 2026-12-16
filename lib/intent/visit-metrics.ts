import { getViewPageDuration } from "@/lib/tinybird";
import {
  type VideoPlaybackEvent,
  completionRate,
  countablePlaybackEvents,
  resolveVideoLength,
  watchTimeSeconds,
} from "@/lib/video-analytics/playback";

type Visit = { id: string; viewedAt: Date };
type Document = {
  id: string;
  numPages: number | null;
  versions: {
    createdAt: Date;
    versionNumber: number;
    numPages: number | null;
    length: number | null;
  }[];
};

// The dashboard and worker must use the same version, duration and rounding.
export async function documentMetrics(view: Visit, document: Document) {
  const response = await getViewPageDuration({
    documentId: document.id,
    viewId: view.id,
    since: 0,
  });
  const version = document.versions.find((v) => v.createdAt <= view.viewedAt);
  const versionNumPages = version?.numPages || document.numPages || 0;
  const duration = {
    ...response,
    data: response.data.filter(({ pageNumber, sum_duration }) => {
      const page = Number(pageNumber);
      return (
        Number.isSafeInteger(page) &&
        page > 0 &&
        (!versionNumPages || page <= versionNumPages) &&
        Number.isFinite(sum_duration) &&
        sum_duration > 0
      );
    }),
  };
  return {
    duration,
    totalDuration: duration.data.reduce(
      (sum, row) => sum + row.sum_duration,
      0,
    ),
    completionRate: versionNumPages
      ? Math.round((100 * duration.data.length) / versionNumPages)
      : 0,
    versionNumber: version?.versionNumber || 1,
    versionNumPages,
  };
}

export function videoMetrics(
  view: Visit,
  document: Document,
  events: VideoPlaybackEvent[],
) {
  const version = document.versions.find((v) => v.createdAt <= view.viewedAt);
  const countable = countablePlaybackEvents(events);
  const { total, unique } = watchTimeSeconds(countable);
  const videoLength = resolveVideoLength(version?.length, countable);
  return {
    duration: {
      data: [],
      totalWatchTime: total,
      uniqueWatchTime: unique,
      videoLength,
    },
    totalDuration: total * 1000,
    completionRate: Math.round(completionRate(unique, videoLength)),
    versionNumber: version?.versionNumber || 1,
    versionNumPages: 0,
  };
}
