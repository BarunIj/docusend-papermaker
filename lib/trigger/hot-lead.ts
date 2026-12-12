import { task } from "@trigger.dev/sdk";

import { dispatchHotLeadAlert } from "@/lib/intent/send-hot-lead-alert";

export const hotLeadTask = task({
  id: "evaluate-hot-lead",
  queue: { concurrencyLimit: 1 },
  retry: {
    maxAttempts: 5,
    minTimeoutInMs: 3000,
    maxTimeoutInMs: 90_000,
    factor: 3,
  },
  run: async ({ viewId }: { viewId: string }) => ({
    queued: await dispatchHotLeadAlert(viewId),
  }),
});
