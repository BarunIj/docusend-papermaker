import { NextResponse } from "next/server";

import { authorizeIntelligenceCron } from "@/ee/features/deal-intelligence/lib/cron-auth";
import { runScheduledIntelligence } from "@/ee/features/deal-intelligence/lib/scheduled";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(req: Request) {
  if (
    !authorizeIntelligenceCron(
      req.headers.get("authorization"),
      process.env.CRON_SECRET,
    )
  )
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const cursor = new URL(req.url).searchParams.get("cursor") ?? undefined;
  if (cursor && !/^[A-Za-z0-9_-]{1,100}$/.test(cursor))
    return NextResponse.json({ error: "Invalid cursor" }, { status: 400 });
  try {
    return NextResponse.json(await runScheduledIntelligence(cursor));
  } catch {
    return NextResponse.json(
      { error: "Intelligence scheduler unavailable" },
      { status: 500 },
    );
  }
}

export const POST = GET;
