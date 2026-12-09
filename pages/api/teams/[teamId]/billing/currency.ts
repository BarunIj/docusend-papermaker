import { stripeInstance } from "@/ee/stripe";
import { parseCurrency } from "@/ee/stripe/currency";
import { isOldAccount } from "@/ee/stripe/utils";

import { withTeamApi } from "@/lib/api/auth/with-session-team";
import prisma from "@/lib/prisma";

export default withTeamApi(async ({ req, res, teamId }) => {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).end();
  }
  res.setHeader("Cache-Control", "private, no-store");
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { plan: true, subscriptionId: true },
  });
  if (!team) return res.status(404).json({ error: "Team not found" });
  if (!team.subscriptionId) return res.status(200).json({ currency: null });
  try {
    const subscription = await stripeInstance(
      isOldAccount(team.plan),
    ).subscriptions.retrieve(team.subscriptionId);
    return res
      .status(200)
      .json({ currency: parseCurrency(subscription.currency) });
  } catch {
    return res
      .status(502)
      .json({ error: "Unable to load subscription currency" });
  }
});
