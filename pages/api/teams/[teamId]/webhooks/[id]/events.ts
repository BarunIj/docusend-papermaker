import { withTeamApi } from "@/lib/api/auth/with-session-team";
import prisma from "@/lib/prisma";
import { getWebhookEvents } from "@/lib/tinybird/pipes";

export default withTeamApi(
  async ({ req, res, teamId }) => {
    const webhookId = req.query.id;
    if (typeof webhookId !== "string")
      return res.status(400).json({ error: "Missing webhook ID" });
    if (req.method === "GET") {
      try {
        const { pId } = await prisma.webhook.findUniqueOrThrow({
          where: {
            id: webhookId,
            teamId,
          },
          select: {
            pId: true,
          },
        });

        const events = await getWebhookEvents({
          webhookId: pId,
        });

        const parsedEvents = events.data.map((event) => ({
          ...event,
          request_body: JSON.parse(event.request_body as string),
        }));

        return res.status(200).json(parsedEvents);
      } catch (error) {
        console.error(error);
        return res.status(500).json({ error: "Internal server error" });
      }
    }

    return res.status(405).json({ error: "Method not allowed" });
  },
  { requiredPermissions: ["webhooks.write"] },
);
