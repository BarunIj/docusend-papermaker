import { waitUntil } from "@vercel/functions";

import prisma from "@/lib/prisma";
import { traceMetrics } from "@/lib/workspace-operations/measure";

type Verb = "GET" | "POST" | "DELETE";
// A compact, fixed projection. Never serialize the incoming request, directory
// identifiers, or provider responses. Keep event times independent of flush time.
type Row = [
  verb: Verb,
  status: number,
  units: number,
  ms: number,
  sampled: boolean,
  at: number,
];
type Batch = { rows: Row[]; done: Promise<void> };
const batches = new Map<string, Batch>();

async function persist(teamId: string, rows: Row[]) {
  // One parameterized statement per team and batch. Create the parent without
  // changing the v2 rate counter. Prune on the same 1-in-16 cadence as measure.
  const prune = Math.random() < 1 - (15 / 16) ** rows.length;
  await prisma.$executeRaw`
    WITH provision AS (
      INSERT INTO "WorkspaceWindow" ("teamId", feature, count)
      VALUES (${teamId}, 'directory-sync', 0)
      ON CONFLICT ("teamId", feature) DO NOTHING
    ), expired AS (
      DELETE FROM "WorkspaceSpan" WHERE ${prune} AND id IN (
        SELECT id FROM "WorkspaceSpan" WHERE "teamId" = ${teamId}
          AND "observedAt" < now() - interval '24 hours'
        ORDER BY "observedAt" LIMIT 256
      )
    )
    INSERT INTO "WorkspaceSpan"
      (id, "teamId", feature, verb, status, units, "latencyMs", sampled, "observedAt")
    SELECT gen_random_uuid()::text, ${teamId}, 'directory-sync', event->>0,
           (event->>1)::int, (event->>2)::int, (event->>3)::int, (event->>4)::boolean,
           timestamp 'epoch' + (event->>5)::bigint * interval '1 millisecond'
    FROM jsonb_array_elements(${JSON.stringify(rows)}::jsonb) AS events(event)`;
}

export function recordDirectorySync(
  teamId: string,
  verb: Verb,
  start: number,
  status: number,
  units: number,
) {
  try {
    const { latencyMs, sampled } = traceMetrics(
      start,
      status,
      units,
      Math.random() < 0.1,
    );
    let batch = batches.get(teamId);
    if (!batch) {
      const rows: Row[] = [];
      const done = new Promise<void>((resolve) => setImmediate(resolve))
        .then(() => {
          if (batches.get(teamId)?.rows === rows) batches.delete(teamId);
          return persist(teamId, rows);
        })
        .catch(() => console.warn("Directory measurements unavailable"));
      batch = { rows, done };
      batches.set(teamId, batch);
    }
    batch.rows.push([verb, status, units, latencyMs, sampled, Date.now()]);
    if (batch.rows.length >= 256) batches.delete(teamId);
    // Register with each invocation, including those sharing a batch.
    waitUntil(batch.done);
  } catch {
    console.warn("Directory measurements unavailable");
  }
}
