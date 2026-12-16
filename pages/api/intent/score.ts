import { NextApiRequest, NextApiResponse } from "next";

import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { getServerSession } from "next-auth";
import { z } from "zod";

import {
  buildHotLeadFollowUpDraft,
  calculateLeadIntentScore,
} from "@/lib/intent/intent-scoring";

// An authenticated calculator only. Delivery always starts from a recorded visit.
const scoreRequestSchema = z
  .object({
    documentName: z.string().trim().min(1).max(512).default("Shared Document"),
    viewerName: z.string().max(256).nullable().optional(),
    viewerEmail: z.string().email().nullable().optional(),
    totalDurationMs: z.number().min(0),
    completionRate: z.number().min(0).max(100),
    highIntentPageDwellMs: z.number().min(0).optional(),
    repeatVisits: z.number().int().min(1).optional(),
    downloaded: z.boolean().optional(),
    verifiedEmail: z.boolean().optional(),
    topPages: z.array(z.number().int().positive()).max(3).optional(),
    threshold: z.number().int().min(1).max(100).optional(),
  })
  .strict();

export default async function handle(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") {
    return res.status(405).json({ message: "Method Not Allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  if (!session?.user) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const parsed = scoreRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: "Invalid intent scoring payload",
      errors: parsed.error.flatten(),
    });
  }

  const data = parsed.data;
  const intent = calculateLeadIntentScore({
    totalDurationMs: data.totalDurationMs,
    completionRate: data.completionRate,
    highIntentPageDwellMs: data.highIntentPageDwellMs,
    repeatVisits: data.repeatVisits,
    downloaded: data.downloaded,
    verifiedEmail: data.verifiedEmail,
    threshold: data.threshold,
  });

  const followUpDraft = buildHotLeadFollowUpDraft({
    viewerName: data.viewerName,
    viewerEmail: data.viewerEmail,
    documentName: data.documentName,
    topPages: data.topPages,
    score: intent.score,
  });

  return res.status(200).json({
    intent,
    alertDispatched: false,
    webhooksCount: 0,
    followUpDraft,
  });
}
