import { withTeamApi } from "@/lib/api/auth/with-session-team";
import { loadBuyerEngagement } from "@/lib/buyer-engagement/room";
import prisma from "@/lib/prisma";
import { stringifyCsv } from "@/lib/utils/csv-parse";

export const config = { maxDuration: 30 };

export default withTeamApi(
  async ({ req, res, teamId, membership }) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).end();
    }

    const { id, format } = req.query;
    if (
      typeof id !== "string" ||
      !id ||
      (format !== undefined && format !== "csv")
    ) {
      return res.status(400).json({ error: "Invalid report request." });
    }

    const canExport = membership.role === "ADMIN";
    if (format === "csv" && !canExport) {
      return res
        .status(403)
        .json({ error: "Only a team administrator can approve a CRM export." });
    }
    try {
      const room = await prisma.dataroom.findUnique({
        where: { id, teamId },
        select: { id: true, name: true },
      });
      if (!room) return res.status(404).json({ error: "Data room not found." });
      if (!process.env.TINYBIRD_TOKEN?.trim()) {
        return format === "csv"
          ? res
              .status(503)
              .json({ error: "Buyer engagement analytics require Tinybird." })
          : res.status(200).json({ room, status: "unconfigured" });
      }

      try {
        const report = await loadBuyerEngagement(teamId, id);
        if (format !== "csv")
          return res
            .status(200)
            .json({ room, status: "ready", report, canExport });

        const columns = [
          "Email",
          "Buyer intent score",
          "Room visits",
          "Documents viewed",
          "Active seconds",
          "Last activity UTC",
        ];
        const csv = stringifyCsv(
          columns,
          report.buyers.map((buyer) => ({
            Email: buyer.email,
            "Buyer intent score": buyer.score,
            "Room visits": buyer.visits,
            "Documents viewed": buyer.documents,
            "Active seconds": buyer.activeSeconds,
            "Last activity UTC": buyer.lastAt,
          })),
        );
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader(
          "Content-Disposition",
          'attachment; filename="buyer-engagement.csv"',
        );
        return res.status(200).send(csv);
      } catch {
        return format === "csv"
          ? res.status(503).json({
              error: "Buyer engagement analytics are temporarily unavailable.",
            })
          : res.status(200).json({ room, status: "unavailable" });
      }
    } catch {
      return res.status(500).json({ error: "Could not load the data room." });
    }
  },
  { dataroomParam: "id", requiredPermissions: ["analytics.read"] },
);
