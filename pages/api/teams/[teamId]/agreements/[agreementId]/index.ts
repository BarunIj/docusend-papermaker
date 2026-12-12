import { waitUntil } from "@vercel/functions";
import { z } from "zod";

import { withTeamApi } from "@/lib/api/auth/with-session-team";
import { revalidateLinksForAgreement } from "@/lib/api/links/revalidate";
import { errorhandler } from "@/lib/errorHandler";
import prisma from "@/lib/prisma";
import { validateContent } from "@/lib/utils/sanitize-html";

export const config = { supportsResponseStreaming: true };

const updateAgreementSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(150, "Name must be less than 150 characters")
    .optional(),
  content: z
    .string()
    .max(3000, "Content must be less than 3000 characters")
    .optional(),
  requireName: z.boolean().optional(),
});

export default withTeamApi(
  async ({ req, res, teamId, userId }) => {
    const { agreementId } = req.query;
    if (typeof agreementId !== "string" || !agreementId) {
      return res.status(400).json({ error: "Missing agreement ID" });
    }
    if (req.method === "PATCH") {
      try {
        const parseResult = updateAgreementSchema.safeParse(req.body);
        if (!parseResult.success) {
          return res.status(400).json({
            error: "Invalid request body",
            details: parseResult.error.flatten().fieldErrors,
          });
        }

        const existing = await prisma.agreement.findFirst({
          where: {
            id: agreementId,
            teamId,
            deletedAt: null,
          },
          select: { id: true, contentType: true, signingProvider: true },
        });

        if (!existing) {
          return res.status(404).json({ error: "Agreement not found" });
        }

        const { name, content, requireName } = parseResult.data;

        const data: {
          name?: string;
          content?: string;
          requireName?: boolean;
        } = {};

        if (typeof name === "string") {
          data.name = name.trim();
        }
        if (
          typeof requireName === "boolean" &&
          existing.signingProvider !== "CLICKWRAP"
        ) {
          data.requireName = requireName;
        }
        if (typeof content === "string") {
          if (existing.contentType === "SIGNING") {
            return res.status(400).json({
              error:
                "Signing agreement content is managed through the signing template and cannot be edited here.",
            });
          }
          if (existing.signingProvider === "CLICKWRAP" && !content.trim()) {
            return res.status(400).json({ error: "NDA text is required." });
          }
          data.content =
            existing.contentType === "LINK" ||
            existing.signingProvider === "CLICKWRAP"
              ? content.trim()
              : validateContent(content, 3000);
        }

        if (Object.keys(data).length === 0) {
          return res.status(400).json({ error: "No fields to update" });
        }

        const updated = await prisma.agreement.update({
          where: { id: agreementId, teamId, deletedAt: null },
          data,
        });

        if (updated.signingProvider === "CLICKWRAP") {
          waitUntil(revalidateLinksForAgreement(teamId, agreementId));
        }
        return res.status(200).json(updated);
      } catch (error) {
        errorhandler(error, res);
      }
    } else if (req.method === "PUT") {
      try {
        const removed = await prisma.agreement.updateMany({
          where: { id: agreementId, teamId, deletedAt: null },
          data: { deletedAt: new Date(), deletedBy: userId },
        });
        if (!removed.count) {
          return res.status(404).json({ error: "Agreement not found" });
        }
        waitUntil(revalidateLinksForAgreement(teamId, agreementId));
        return res.status(200).json({ message: "Agreement deleted" });
      } catch (error) {
        errorhandler(error, res);
      }
    } else {
      res.setHeader("Allow", ["PATCH", "PUT"]);
      return res.status(405).end(`Method ${req.method} Not Allowed`);
    }
  },
  { requiredPermissions: ["team.write"] },
);
