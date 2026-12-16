import { NextRequest, NextResponse } from "next/server";

import { getBriefingScope } from "@/ee/features/ai/lib/briefing/access";
import {
  BriefingError,
  collectEvidence,
} from "@/ee/features/ai/lib/briefing/evidence";
import { generateBriefing } from "@/ee/features/ai/lib/briefing/generate";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import { verifyDataroomSession } from "@/lib/auth/dataroom-auth";
import { ratelimit } from "@/lib/redis";

export const maxDuration = 120;

const id = z.string().regex(/^[\w-]{1,128}$/);
const params = z.object({ linkId: id, dataroomId: id }).strict();
const headers = { "Cache-Control": "private, no-store" };
const failure = (status: number, error: string) =>
  NextResponse.json({ error }, { status, headers });

export async function POST(request: NextRequest) {
  const body = params.safeParse(await request.json().catch(() => null));
  if (!body.success) return failure(400, "Invalid room request.");
  const { linkId, dataroomId } = body.data;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(110000)]);
  try {
    const session = await verifyDataroomSession(request, linkId, dataroomId);
    if (!session)
      return failure(401, "Open the data room again to renew your session.");
    const scope = await getBriefingScope(session);
    if (!scope) return failure(403, "Briefings are unavailable for this link.");
    if (!process.env.OPENAI_API_KEY)
      return failure(503, "AI is unavailable for this room.");
    const [viewer, team] = await Promise.all([
      ratelimit(3, "10 m").limit("briefing:view:" + session.viewId),
      ratelimit(30, "10 m").limit("briefing:team:" + scope.teamId),
    ]);
    // Upstash can report success on timeout. Require a real quota decision
    // before reading private files or starting a paid model request.
    if (viewer.reason === "timeout" || team.reason === "timeout")
      return failure(
        503,
        "Briefing limits are temporarily unavailable. Please retry.",
      );
    if (!viewer.success || !team.success)
      return failure(429, "Briefing limit reached. Try again in ten minutes.");
    const { pages, coverage } = await collectEvidence(scope, signal);
    const briefing = await generateBriefing(pages, signal);

    // Permissions or a primary version may change during a long generation.
    const current = await verifyDataroomSession(request, linkId, dataroomId);
    if (
      !current ||
      current.viewId !== session.viewId ||
      !isDeepStrictEqual(scope, await getBriefingScope(current))
    ) {
      return failure(
        409,
        "Room access or documents changed. Reopen the room and try again.",
      );
    }
    return NextResponse.json({ ...briefing, coverage }, { headers });
  } catch (error) {
    if (error instanceof BriefingError)
      return failure(error.status, error.message);
    // Storage and provider errors can contain private content and signed URLs.
    if (signal.aborted)
      return failure(504, "The briefing timed out. Please retry.");
    return failure(
      502,
      "We couldn't read or summarize these PDFs. Please retry.",
    );
  }
}
