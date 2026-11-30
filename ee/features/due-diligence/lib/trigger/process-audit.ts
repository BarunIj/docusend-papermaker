import { schedules, task } from "@trigger.dev/sdk";

import prisma from "@/lib/prisma";

import {
  claimableAudits,
  processAudit,
  settleInterruptedAudits,
} from "../../jobs/process-audit";

export const processDueDiligenceAuditTask = task({
  id: "process-due-diligence-audit",
  retry: { maxAttempts: 3 },
  maxDuration: 3600,
  run: async (payload: { auditId: string }) => {
    if (!payload.auditId || typeof payload.auditId !== "string")
      throw new Error("Audit ID required");
    const result = await processAudit(payload.auditId, { retryFailed: true });
    if (result.status === "FAILED")
      throw new Error(
        "Audit failed; check its internal status before retrying",
      );
    return result;
  },
});

/** Requeue work when a process dies before it can release its lease or dispatch fails. */
export const recoverDueDiligenceAudits = schedules.task({
  id: "recover-due-diligence-audits",
  cron: "*/5 * * * *",
  run: async () => {
    const now = new Date();
    await settleInterruptedAudits(now);
    const pending = await prisma.dueDiligenceAudit.findMany({
      where: {
        ...claimableAudits(now),
        updatedAt: { lte: new Date(now.getTime() - 5 * 60_000) },
      },
      orderBy: { updatedAt: "asc" },
      select: { id: true, attempts: true, updatedAt: true },
      take: 20,
    });
    if (pending.length) {
      await processDueDiligenceAuditTask.batchTrigger(
        pending.map((audit) => ({
          payload: { auditId: audit.id },
          options: {
            idempotencyKey: `audit-recovery:${audit.id}:${audit.attempts}:${audit.updatedAt.getTime()}`,
            idempotencyKeyTTL: "5m",
          },
        })),
      );
    }
    return { requeued: pending.length };
  },
});
