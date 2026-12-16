import { withTeamApi } from "@/lib/api/auth/with-session-team";
import { newId } from "@/lib/id-helper";
import prisma from "@/lib/prisma";
import { createWebhookSchema } from "@/lib/zod/schemas/webhooks";

export default withTeamApi(
  async ({ req, res, teamId }) => {
    if (req.method === "GET") {
      // GET /api/teams/:teamId/webhooks
      try {
        const webhooks = await prisma.webhook.findMany({
          where: {
            teamId: teamId,
          },
        });

        return res.status(200).json(webhooks);
      } catch (error) {
        console.error("Error fetching webhooks:", error);
        return res.status(500).json({ error: "Failed to fetch webhooks" });
      }
    } else if (req.method === "POST") {
      // POST /api/teams/:teamId/webhooks
      try {
        const { name, url, secret, triggers } = createWebhookSchema.parse(
          req.body,
        );

        const webhookId = newId("webhook");

        const webhook = await prisma.webhook.create({
          data: {
            pId: webhookId,
            name: name,
            url: url,
            secret: secret,
            triggers: triggers,
            teamId: teamId,
          },
        });

        return res.status(201).json(webhook);
      } catch (error) {
        console.error("Error creating webhook:", error);
        return res.status(500).json({ error: "Failed to create webhook" });
      }
    }

    return res.status(405).json({ error: "Method not allowed" });
  },
  { requiredPermissions: ["webhooks.write"] },
);
