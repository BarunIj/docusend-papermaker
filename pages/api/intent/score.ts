import { NextApiRequest, NextApiResponse } from "next";

import { getServerSession } from "next-auth";
import { z } from "zod";

import {
  buildHotLeadFollowUpDraft,
  calculateLeadIntentScore,
} from "@/lib/intent/intent-scoring";
import { dispatchHotLeadAlert } from "@/lib/intent/send-hot-lead-alert";
import prisma from "@/lib/prisma";
import { CustomUser } from "@/lib/types";
import { authOptions } from "@/pages/api/auth/[...nextauth]";

const scoreRequestSchema = z.object({
  teamId: z.string().optional(),
  linkId: z.string().optional(),
  viewId: z.string().optional(),
  documentId: z.string().optional(),
  documentName: z.string().min(1).default("Shared Document"),
  viewerName: z.string().nullable().optional(),
  viewerEmail: z.string().email().nullable().optional(),
  totalDurationMs: z.number().min(0),
  completionRate: z.number().min(0).max(100),
  highIntentPageDwellMs: z.number().min(0).optional(),
  repeatVisits: z.number().int().min(1).optional(),
  downloaded: z.boolean().optional(),
  verifiedEmail: z.boolean().optional(),
  topPages: z.array(z.number().int().positive()).optional(),
  threshold: z.number().int().min(1).max(100).optional(),
  triggerAlert: z.boolean().optional(),
});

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
  const userId = (session.user as CustomUser).id;

  if (data.triggerAlert && data.teamId && data.linkId && data.viewId) {
    const membership = await prisma.userTeam.findFirst({
      where: {
        teamId: data.teamId,
        userId,
      },
      select: { teamId: true },
    });

    if (!membership) {
      return res.status(403).json({ message: "Forbidden" });
    }

    const result = await dispatchHotLeadAlert({
      teamId: data.teamId,
      linkId: data.linkId,
      viewId: data.viewId,
      documentId: data.documentId,
      documentName: data.documentName,
      viewerName: data.viewerName,
      viewerEmail: data.viewerEmail,
      totalDurationMs: data.totalDurationMs,
      completionRate: data.completionRate,
      highIntentPageDwellMs: data.highIntentPageDwellMs,
      repeatVisits: data.repeatVisits,
      downloaded: data.downloaded,
      verifiedEmail: data.verifiedEmail,
      topPages: data.topPages,
      threshold: data.threshold,
    });

    return res.status(200).json(result);
  }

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
