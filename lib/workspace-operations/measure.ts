import { randomUUID } from "node:crypto";

import prisma from "@/lib/prisma";

// The feature is a route constant, never a URL supplied by the client.
export type Observation = {
  teamId: string;
  feature: string;
  verb: string;
  start: number;
  status: number;
  units: number;
  blocked?: boolean;
};

export function traceMetrics(
  start: number,
  status: number,
  units: number,
  headSample: boolean,
) {
  const latencyMs = Math.max(
    0,
    Math.min(3600000, Math.ceil(performance.now() - start)),
  );
  const sampled = status >= 500 || latencyMs >= 500 || units > 1 || headSample;
  return { latencyMs, sampled };
}

export async function measure(m: Observation) {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(m.feature)) return;
  const { teamId, feature, verb, status, units } = m;
  const id = randomUUID();
  const { latencyMs, sampled } = traceMetrics(
    m.start,
    status,
    units,
    parseInt(id.slice(0, 4), 16) < 6554,
  );
  // Store one small measurement per event, keep traces only for samples.
  // A failing collector must not undo a committed operation or change its receipt.
  try {
    await prisma.workspaceSpan.create({
      data: { id, teamId, feature, verb, status, units, latencyMs, sampled },
    });
  } catch {
    console.warn("Workspace measurements unavailable");
  }
  // A storage outage in the span collector must not disable the cooldown.
  if (status >= 500 && !m.blocked && feature !== "multi-tier-vdr") {
    try {
      await prisma.$executeRaw`UPDATE "WorkspaceWindow" SET
 "failureCount"=CASE WHEN "failedSince">now()-interval '30 seconds' THEN "failureCount"+1 ELSE 1 END,
 "resumeAt"=CASE WHEN "failedSince">now()-interval '30 seconds' AND "failureCount">=4 THEN now()+interval '15 seconds' ELSE NULL END,
 "failedSince"=CASE WHEN "failedSince">now()-interval '30 seconds' THEN "failedSince" ELSE now() END
 WHERE "teamId"=${teamId} AND feature=${feature}`;
    } catch {
      console.warn("Workspace cooldown unavailable");
    }
  }
  if (id.startsWith("0")) {
    try {
      await prisma.$executeRaw`DELETE FROM "WorkspaceSpan" WHERE id IN (SELECT id FROM "WorkspaceSpan" WHERE "teamId"=${teamId} AND "observedAt"<now()-interval '24 hours' ORDER BY "observedAt" LIMIT 256)`;
    } catch {
      console.warn("Workspace retention unavailable");
    }
  }
}
