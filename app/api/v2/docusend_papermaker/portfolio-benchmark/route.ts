import { createHmac } from "node:crypto";

import { read, write } from "@/lib/portfolio-benchmark/operations";
import { workspaceEndpoint } from "@/lib/workspace-operations/endpoint";

export const dynamic = "force-dynamic";
const spec = {
  feature: "portfolio-benchmark",
  contract: 1,
  readers: ["ADMIN"],
  writers: ["ADMIN"],
  read,
  write,
} satisfies Parameters<typeof workspaceEndpoint>[0];

const operation = workspaceEndpoint(spec);
export { operation as POST, operation as PATCH, operation as DELETE };

export async function GET(request: Request) {
  const key = process.env.PORTFOLIO_POSTHOG_PROJECT_KEY;
  const secret = process.env.PORTFOLIO_TELEMETRY_SECRET;
  const teams = process.env.PORTFOLIO_TELEMETRY_TEAMS?.split(",").map((id) =>
    id.trim(),
  );
  // Intermediaries can combine duplicate preference headers. Any opt-out wins.
  const optedOut = (name: string) =>
    request.headers
      .get(name)
      ?.split(",")
      .some((value) => value.trim() === "1");
  if (
    !key ||
    !secret ||
    secret.length < 32 ||
    !teams?.length ||
    optedOut("dnt") ||
    optedOut("sec-gpc")
  )
    return operation(request);

  // Derive the pseudonym from authenticated context only. Never pass the
  // benchmark, staff identity, visit data or a customer's IP to analytics.
  let viewer: string | undefined;
  const response = await workspaceEndpoint({
    ...spec,
    async read(ctx, query) {
      const report = await read(ctx, query);
      if (teams.includes(ctx.teamId) && report.benchmarks.length) {
        const week = Math.floor((Date.now() - 4 * 86400000) / 604800000);
        viewer = createHmac("sha256", secret)
          .update(
            JSON.stringify(["portfolio.view.v1", week, ctx.teamId, ctx.userId]),
          )
          .digest("hex");
      }
      return report;
    },
  })(request);

  // Send after commit so a slow or unavailable collector holds no SQL locks.
  if (response.ok && viewer) {
    try {
      const receipt = await fetch("https://us.i.posthog.com/capture/", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(750),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: key,
          event: "portfolio_benchmark_viewed",
          properties: {
            distinct_id: viewer,
            $process_person_profile: false,
            $geoip_disable: true,
          },
        }),
      });
      await receipt.body?.cancel();
      if (!receipt.ok) throw new Error("Collector unavailable");
    } catch {
      console.warn("Portfolio view telemetry unavailable");
    }
  }
  return response;
}
