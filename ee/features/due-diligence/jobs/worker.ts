/** Run with: node --env-file-if-exists=.env --env-file-if-exists=.env.local --import tsx ee/features/due-diligence/jobs/worker.ts */
import prisma from "@/lib/prisma";

import {
  claimableAudits,
  processAudit,
  settleInterruptedAudits,
} from "./process-audit";

let running = true;
process.once("SIGTERM", () => {
  running = false;
});
process.once("SIGINT", () => {
  running = false;
});

async function main() {
  console.log(
    "Due diligence worker started (document contents and provider secrets are never logged)",
  );
  try {
    while (running) {
      const now = new Date();
      await settleInterruptedAudits(now);
      const audits = await prisma.dueDiligenceAudit.findMany({
        where: claimableAudits(now),
        select: { id: true },
        orderBy: { createdAt: "asc" },
        take: 1,
      });
      if (audits[0]) {
        const result = await processAudit(audits[0].id);
        console.log("Audit execution ended", {
          auditId: audits[0].id,
          status: result.status,
        });
      } else await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch(() => {
  console.error("Worker stopped: check database connectivity and migrations");
  process.exitCode = 1;
});
