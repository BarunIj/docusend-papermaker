import { withTeamApi } from "@/lib/api/auth/with-session-team";
import { reviewReadinessGaps } from "@/lib/dataroom/readiness/r38";
import {
  getSavedReadiness,
  hasCurrentNewConfirmations,
  indexReadinessRoom,
  loadReadinessRoom,
  presentReadiness,
} from "@/lib/dataroom/readiness/room";
import { updateReadinessSchema } from "@/lib/dataroom/readiness/schema";
import { READINESS_TEMPLATES } from "@/lib/dataroom/readiness/templates";
import { generateReadinessWorkbook } from "@/lib/dataroom/readiness/workbook";
import prisma from "@/lib/prisma";

export default withTeamApi(
  async ({ req, res, teamId, permissions }) => {
    res.setHeader("Cache-Control", "private, no-store");
    const dataroomId = req.query.id;
    if (typeof dataroomId !== "string" || !dataroomId) {
      return res.status(400).json({ error: "Invalid data room." });
    }
    const canWrite = permissions.has("datarooms.write");

    try {
      if (req.method === "GET") {
        if (req.query.format !== undefined && req.query.format !== "xlsx") {
          return res.status(400).json({ error: "Invalid report format." });
        }
        const room = await loadReadinessRoom(prisma, teamId, dataroomId);
        if (!room)
          return res.status(404).json({ error: "Data room not found." });
        const { checklist, revision } = getSavedReadiness(room);
        const report = await reviewReadinessGaps(
          presentReadiness(room, checklist, revision, canWrite),
        );

        if (req.query.format === "xlsx") {
          const workbook = await generateReadinessWorkbook(report);
          res.setHeader(
            "Content-Type",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          );
          res.setHeader(
            "Content-Disposition",
            'attachment; filename="m-and-a-readiness.xlsx"',
          );
          return res.send(workbook);
        }
        return res.status(200).json(report);
      }

      if (req.method !== "PATCH") {
        res.setHeader("Allow", "GET, PATCH");
        return res.status(405).end();
      }
      if (!canWrite)
        return res
          .status(403)
          .json({ error: "You do not have permission to edit the checklist." });

      const update = updateReadinessSchema.safeParse(req.body);
      if (!update.success) {
        return res.status(400).json({
          error: update.error.issues[0]?.message ?? "Invalid checklist.",
        });
      }
      const { checklist, revision } = update.data;
      if (!READINESS_TEMPLATES.some(({ id }) => id === checklist.sector)) {
        return res
          .status(400)
          .json({ error: "Select an available industry template." });
      }

      const result = await prisma.$transaction(
        async (tx) => {
          const room = await loadReadinessRoom(tx, teamId, dataroomId);
          if (!room) return { status: 404, error: "Data room not found." };
          if (room.isFrozen)
            return { status: 403, error: "This data room is frozen." };
          const saved = getSavedReadiness(room);
          if (saved.revision !== revision)
            return {
              status: 409,
              error: "The checklist changed. Reload to see the latest version.",
            };

          const index = indexReadinessRoom(room);
          if (!hasCurrentNewConfirmations(saved.checklist, checklist, index)) {
            return {
              status: 409,
              error:
                "An evidence file changed or is unavailable. Reload the index and review the file again.",
            };
          }

          if (revision === 0) {
            await tx.dataroomReadiness.create({
              data: { dataroomId, checklist },
            });
          } else {
            const { count } = await tx.dataroomReadiness.updateMany({
              where: { dataroomId, revision },
              data: { checklist, revision: { increment: 1 } },
            });
            if (count !== 1)
              return {
                status: 409,
                error:
                  "The checklist changed. Reload to see the latest version.",
              };
          }
          return { status: 200, room, index };
        },
        { isolationLevel: "Serializable" },
      );

      if ("error" in result)
        return res.status(result.status).json({ error: result.error });
      return res
        .status(200)
        .json(
          await reviewReadinessGaps(
            presentReadiness(
              result.room,
              checklist,
              revision + 1,
              canWrite,
              result.index,
            ),
          ),
        );
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error.code === "P2002" || error.code === "P2034")
      ) {
        return res.status(409).json({
          error: "The checklist changed. Reload to see the latest version.",
        });
      }
      return res
        .status(500)
        .json({ error: "Could not load or save the readiness report." });
    }
  },
  { requiredPermissions: ["datarooms.read"], dataroomParam: "id" },
);
