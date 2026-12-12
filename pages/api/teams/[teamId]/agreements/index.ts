import { z } from "zod";

import { withTeamApi } from "@/lib/api/auth/with-session-team";
import { errorhandler } from "@/lib/errorHandler";
import prisma from "@/lib/prisma";
import {
  buildAgreementSigningExternalId,
  getSigningAgreementCreateData,
} from "@/lib/signing/agreements";
import { agreementScope } from "@/lib/signing/response-access";
import { log } from "@/lib/utils";
import { validateContent } from "@/lib/utils/sanitize-html";

// Zod schema for agreement creation
const createAgreementSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Name is required")
      .max(150, "Name must be less than 150 characters"),
    content: z
      .string()
      .max(3000, "Content must be less than 3000 characters")
      .optional(),
    contentType: z
      .enum(["LINK", "TEXT", "SIGNING", "CLICKWRAP"])
      .default("SIGNING"),
    requireName: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (data.contentType !== "SIGNING" && !data.content?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Content is required",
        path: ["content"],
      });
    }
  });

export default withTeamApi(
  async (ctx) => {
    const { req, res, teamId, userId, permissions } = ctx;
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method === "GET") {
      try {
        const { scoped, links, responses } = agreementScope(ctx);
        const agreements = await prisma.agreement.findMany({
          where: { teamId, ...(scoped && { links: { some: links } }) },
          include: {
            _count: {
              select: {
                links: { where: { ...links, deletedAt: null } },
                responses: {
                  where: {
                    ...responses,
                    signingStatus: { in: ["SIGNED", "COMPLETED"] },
                  },
                },
              },
            },
          },
        });
        return res.status(200).json(agreements);
      } catch (error) {
        return errorhandler(error, res);
      }
    } else if (req.method === "POST") {
      if (!permissions.has("team.write")) {
        return res
          .status(403)
          .json({ error: "Cannot create a team agreement." });
      }
      try {
        // Validate and parse request body
        const parseResult = createAgreementSchema.safeParse(req.body);
        if (!parseResult.success) {
          return res.status(400).json({
            error: "Invalid request body",
            details: parseResult.error.flatten().fieldErrors,
          });
        }

        const { name, content, contentType, requireName } = parseResult.data;

        const sanitizedContent =
          contentType === "SIGNING" || contentType === "CLICKWRAP"
            ? content?.trim()
            : validateContent(content || "", 3000);

        const agreement = await prisma.$transaction(async (tx) => {
          const created = await tx.agreement.create({
            data: getSigningAgreementCreateData({
              teamId,
              name,
              content: sanitizedContent,
              contentType,
              requireName,
            }),
          });

          if (contentType === "SIGNING") {
            return tx.agreement.update({
              where: {
                id: created.id,
              },
              data: {
                signingExternalId: buildAgreementSigningExternalId(
                  teamId,
                  created.id,
                ),
              },
            });
          }

          return created;
        });

        return res.status(201).json(agreement);
      } catch (error) {
        log({
          message: `Failed to add agreement. \n\n ${error} \n\n*Metadata*: \`{teamId: ${teamId}, userId: ${userId}}\``,
          type: "error",
          mention: true,
        });
        errorhandler(error, res);
      }
    } else {
      // We only allow GET and POST requests
      res.setHeader("Allow", ["GET", "POST"]);
      return res.status(405).end(`Method ${req.method} Not Allowed`);
    }
  },
  { requiredPermissions: ["links.read"] },
);
