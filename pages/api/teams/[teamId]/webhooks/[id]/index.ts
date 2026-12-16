import { withTeamApi } from "@/lib/api/auth/with-session-team";
import prisma from "@/lib/prisma";
import { updateWebhookSchema } from "@/lib/zod/schemas/webhooks";

export default withTeamApi(
  async ({ req, res, teamId }) => {
    const id = req.query.id;
    if (typeof id !== "string")
      return res.status(400).json({ error: "Missing webhook ID" });
    if (req.method === "GET") {
      try {
        const webhook = await prisma.webhook.findFirst({
          where: {
            id,
            teamId,
          },
        });

        if (!webhook) {
          return res.status(404).json({ error: "Webhook not found" });
        }

        return res.status(200).json(webhook);
      } catch (error) {
        console.error(error);
        return res.status(500).json({ error: "Internal server error" });
      }
    }

    if (req.method === "PATCH") {
      try {
        const { name, triggers } = updateWebhookSchema.parse(req.body);

        const webhook = await prisma.webhook.update({
          where: {
            id,
            teamId,
          },
          data: {
            name,
            triggers,
          },
        });

        return res.status(200).json(webhook);
      } catch (error) {
        console.error(error);
        return res.status(500).json({ error: "Internal server error" });
      }
    }

    if (req.method === "DELETE") {
      try {
        await prisma.webhook.delete({
          where: {
            id,
            teamId,
          },
        });

        return res.status(204).end();
      } catch (error) {
        console.error(error);
        return res.status(500).json({ error: "Internal server error" });
      }
    }

    res.setHeader("Allow", ["GET", "PATCH", "DELETE"]);
    return res.status(405).json({ error: `Method ${req.method} Not Allowed` });
  },
  { requiredPermissions: ["webhooks.write"] },
);
