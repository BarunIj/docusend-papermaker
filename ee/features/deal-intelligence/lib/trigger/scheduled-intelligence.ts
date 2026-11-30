import { schedules, task } from "@trigger.dev/sdk";

import { runScheduledIntelligence } from "../scheduled";

const processIntelligencePage = task({
  id: "process-deal-intelligence-page",
  maxDuration: 600,
  run: async ({
    cursor,
    scheduledAt,
  }: {
    cursor?: string;
    scheduledAt: string;
  }) => {
    const result = await runScheduledIntelligence(
      cursor,
      new Date(scheduledAt),
    );
    if (result.nextCursor) {
      await processIntelligencePage.trigger(
        { cursor: result.nextCursor, scheduledAt },
        {
          idempotencyKey: `deal-intelligence:${scheduledAt}:${result.nextCursor}`,
        },
      );
    }
    return {
      processed: result.processed,
      failures: result.results.filter(
        (entry) => entry.status === "retry-needed",
      ).length,
    };
  },
});

export const scheduledDealIntelligence = schedules.task({
  id: "scheduled-deal-intelligence",
  cron: "15 * * * *",
  run: async ({ timestamp }) => {
    const scheduledAt = timestamp.toISOString();
    await processIntelligencePage.trigger(
      { scheduledAt },
      { idempotencyKey: `deal-intelligence:${scheduledAt}:first` },
    );
  },
});
