import { tasks } from "@trigger.dev/sdk";
import { waitUntil } from "@vercel/functions";

import prisma from "@/lib/prisma";
import type { hotLeadTask } from "@/lib/trigger/hot-lead";

export function scheduleHotLeadCheck(viewId: string) {
  if (!process.env.TRIGGER_SECRET_KEY) return;
  waitUntil(
    enqueueIfSubscribed(viewId).catch(() => {
      console.error("Could not schedule hot lead evaluation");
    }),
  );
}

async function enqueueIfSubscribed(viewId: string) {
  const subscribed = await prisma.view.findFirst({
    where: {
      id: viewId,
      isArchived: false,
      viewType: "DOCUMENT_VIEW",
      team: {
        plan: { notIn: ["free", "pro"] },
        webhooks: { some: { triggers: { array_contains: ["lead.hot"] } } },
      },
      OR: [
        { hotLeadAlert: null },
        { hotLeadAlert: { pendingWebhookIds: { isEmpty: false } } },
      ],
    },
    select: { id: true },
  });
  if (!subscribed) return;

  // Allow analytics ingestion to settle and combine rapid page transitions.
  await tasks.trigger<typeof hotLeadTask>(
    "evaluate-hot-lead",
    { viewId },
    {
      concurrencyKey: viewId,
      debounce: { key: viewId, delay: "2s" },
    },
  );
}
