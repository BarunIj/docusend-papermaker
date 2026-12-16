import { z } from "zod";

import { withTeamApi } from "@/lib/api/auth/with-session-team";
import prisma from "@/lib/prisma";

const settingsSchema = z
  .object({
    threshold: z.number().int().min(1).max(100),
    keyPages: z.array(z.number().int().positive().max(2147483647)).max(50),
  })
  .strict();

export default withTeamApi(
  async ({ req, res, teamId }) => {
    if (req.method !== "PUT") {
      res.setHeader("Allow", "PUT");
      return res.status(405).end();
    }
    const documentId = req.query.id;
    const parsed = settingsSchema.safeParse(req.body);
    if (typeof documentId !== "string" || !parsed.success) {
      return res.status(400).json({
        error: "Enter a threshold from 1 to 100 and up to 50 page numbers.",
      });
    }
    const document = await prisma.document.findUnique({
      where: { id: documentId, teamId },
      select: {
        numPages: true,
        type: true,
        versions: {
          where: { isPrimary: true },
          take: 1,
          select: { numPages: true },
        },
      },
    });
    if (!document)
      return res.status(404).json({ error: "Document not found." });

    const numPages = document.versions[0]?.numPages ?? document.numPages;
    const { threshold, keyPages } = parsed.data;
    if (
      keyPages.length &&
      (document.type === "video" ||
        !numPages ||
        keyPages.some((p) => p > numPages))
    ) {
      return res
        .status(400)
        .json({ error: "Choose pages from the current document." });
    }
    const data = {
      threshold,
      keyPages: [...new Set(keyPages)].sort((a, b) => a - b),
    };
    const result = await prisma.documentIntentSettings.upsert({
      where: { documentId },
      create: { documentId, ...data },
      update: data,
      select: { threshold: true, keyPages: true },
    });
    return res.status(200).json(result);
  },
  { requiredPermissions: ["webhooks.write"] },
);
