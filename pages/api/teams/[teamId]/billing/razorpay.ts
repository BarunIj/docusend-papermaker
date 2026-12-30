import {
  BillingConflict,
  checkout,
  razorpayEnabled,
  syncSubscription,
} from "@/ee/features/billing/razorpay/subscriptions";
import { z } from "zod";

import { withTeamApi } from "@/lib/api/auth/with-session-team";

const action = z.discriminatedUnion("action", [
  z
    .object({ action: z.literal("checkout"), tier: z.enum(["pro", "agency"]) })
    .strict(),
  z.object({ action: z.literal("refresh") }).strict(),
  z.object({ action: z.literal("cancel") }).strict(),
]);

export default withTeamApi(
  async ({ req, res, teamId }) => {
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      res.status(405).end();
      return;
    }
    if (!razorpayEnabled()) {
      res.status(503).json({ error: "Razorpay is unavailable." });
      return;
    }
    const parsed = action.safeParse(req.body);
    if (
      !req.headers["content-type"]?.startsWith("application/json") ||
      !parsed.success
    ) {
      res.status(400).json({ error: "Invalid billing request." });
      return;
    }
    try {
      if (parsed.data.action === "checkout") {
        const url = await checkout(teamId, parsed.data.tier);
        res.status(200).json({ url });
      } else {
        await syncSubscription(
          teamId,
          undefined,
          parsed.data.action === "cancel",
        );
        res.status(200).json({ ok: true });
      }
    } catch (error) {
      if (error instanceof BillingConflict)
        res.status(409).json({ error: error.message });
      else
        res.status(502).json({
          error: "Unable to update billing. Refresh your plan and try again.",
        });
    }
  },
  { requiredRoles: ["ADMIN"] },
);
