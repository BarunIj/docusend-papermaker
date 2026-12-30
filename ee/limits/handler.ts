import { NextApiRequest, NextApiResponse } from "next";

import { getLimits } from "@/ee/limits/server";
import { getServerSession } from "next-auth/next";

import { authOptions } from "@/lib/auth/auth-options";
import { getFeatureFlags } from "@/lib/featureFlags";
import prisma from "@/lib/prisma";
import { CustomUser } from "@/lib/types";

export default async function handle(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method === "GET") {
    // GET /api/:teamId/limits
    const session = await getServerSession(req, res, authOptions);
    if (!session) {
      return res.status(401).end("Unauthorized");
    }

    const { teamId } = req.query as { teamId: string };
    const userId = (session.user as CustomUser).id;

    try {
      const team = await prisma.team.findUnique({
        where: {
          id: teamId,
          users: {
            some: {
              userId,
              status: "ACTIVE",
              blockedAt: null,
            },
          },
        },
        select: {
          plan: true,
        },
      });

      if (!team) return res.status(403).json({ error: "Forbidden" });
      res.setHeader("Cache-Control", "private, no-store");
      const limits = await getLimits({ teamId, userId });
      const isTrial = team?.plan.includes("drtrial");
      const featureFlags = await getFeatureFlags({ teamId });
      const conversationsInDataroom =
        featureFlags.conversations || limits.conversationsInDataroom || isTrial;
      const dataroomUpload = featureFlags.dataroomUpload || isTrial;

      return res.status(200).json({
        ...limits,
        conversationsInDataroom,
        dataroomUpload,
      });
    } catch (error) {
      return res
        .status(500)
        .json({ error: "Could not load workspace limits." });
    }
  } else {
    res.setHeader("Allow", ["GET"]);
    return res.status(405).end(`Method ${req.method} Not Allowed`);
  }
}
