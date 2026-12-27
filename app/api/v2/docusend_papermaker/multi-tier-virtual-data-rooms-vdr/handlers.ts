import { feature, read, write } from "@/lib/multi-tier-vdr/operations";
import prisma from "@/lib/prisma";
import {
  OperationError,
  type Workspace,
  workspaceEndpoint,
} from "@/lib/workspace-operations/endpoint";

// The breaker is tenant-wide. An outage of its storage also fails closed.
async function recordFailure(teamId: string) {
  await prisma.$executeRaw`INSERT INTO "VdrSyncCircuit" ("teamId") VALUES (${teamId})
    ON CONFLICT ("teamId") DO UPDATE SET
    "startedAt"=CASE WHEN "VdrSyncCircuit"."startedAt" <= now()-interval '30 seconds' THEN now() ELSE "VdrSyncCircuit"."startedAt" END,
    failures=CASE WHEN "VdrSyncCircuit"."startedAt" <= now()-interval '30 seconds' THEN 1 ELSE LEAST("VdrSyncCircuit".failures+1,5) END,
    "retryAt"=CASE WHEN "VdrSyncCircuit"."startedAt" > now()-interval '30 seconds' AND "VdrSyncCircuit".failures>=4 THEN now()+interval '15 seconds' ELSE NULL END`;
}

export async function handle(request: Request) {
  let checked: string | undefined;
  async function check({ tx, teamId }: Workspace) {
    const state = await tx.vdrSyncCircuit.findUnique({ where: { teamId } });
    if (state?.retryAt) {
      if (state.retryAt.getTime() > Date.now())
        throw new OperationError(503, "CIRCUIT_OPEN");
      // A single successful transaction ends the cooldown. Rollback retains it.
      await tx.vdrSyncCircuit.deleteMany({
        where: { teamId, retryAt: state.retryAt },
      });
    }
    checked = teamId;
  }
  const run = workspaceEndpoint({
    feature,
    readers: ["ADMIN", "MANAGER", "MEMBER"],
    writers: request.method === "DELETE" ? ["ADMIN"] : ["ADMIN", "MANAGER"],
    async read(ctx, q) {
      await check(ctx);
      return read(ctx, q);
    },
    async write(ctx, body) {
      await check(ctx);
      return write(ctx, body);
    },
  });
  const response = await run(request);
  response.headers.set("cache-control", "no-store");
  if (response.ok) return response;
  const { error } = await response.json();
  const offline = response.status === 503;
  if (offline && checked) {
    // Never disclose or replace a storage failure with a stale snapshot.
    await recordFailure(checked).catch(() =>
      console.warn("VDR circuit store unavailable"),
    );
  }
  const code = offline ? "OWN03_PROVIDER_UNAVAILABLE" : error.code;
  if (offline) response.headers.set("retry-after", "15");
  return Response.json(
    {
      code,
      error: { ...error, code },
      correlation_id: error.correlation_id,
      retryable: error.retryable,
      degraded_fallback_used: offline,
    },
    { status: response.status, headers: response.headers },
  );
}
