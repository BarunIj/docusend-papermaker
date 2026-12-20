import { isTeamPaused } from "@/ee/features/billing/cancellation/lib/is-team-paused";
import {
  ended,
  razorpayEnabled,
} from "@/ee/features/billing/razorpay/subscriptions";
import { stripeInstance } from "@/ee/stripe";
import type { SubscriptionDiscount } from "@/ee/stripe/functions/get-subscription-item";
import { readSubscriptionDiscount } from "@/ee/stripe/subscription-shapes";
import { isOldAccount } from "@/ee/stripe/utils";

import { withTeamApi } from "@/lib/api/auth/with-session-team";
import prisma from "@/lib/prisma";

export default withTeamApi(async ({ req, res, teamId, role }) => {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).end();
  }
  res.setHeader("Cache-Control", "private, no-store");
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: {
      plan: true,
      razorpaySubscription: {
        select: {
          tier: true,
          status: true,
          cancelAtEnd: true,
          refundedThrough: true,
        },
      },
      stripeId: true,
      subscriptionId: true,
      startsAt: true,
      endsAt: true,
      pausedAt: true,
      pauseStartsAt: true,
      pauseEndsAt: true,
      cancelledAt: true,
      trialStartedAt: true,
      trialEndsAt: true,
      createdAt: true,
    },
  });
  if (!team) return res.status(404).json({ error: "Team not found" });

  let subscriptionCycle: "monthly" | "yearly" | null = null;
  let discount: SubscriptionDiscount | null = null;
  if (team.subscriptionId) {
    const includeDiscount =
      req.query.withDiscount === "true" &&
      (role === "ADMIN" || role === "MANAGER");
    try {
      const subscription = await stripeInstance(
        isOldAccount(team.plan),
      ).subscriptions.retrieve(
        team.subscriptionId,
        includeDiscount ? { expand: ["discount.coupon"] } : undefined,
      );
      const recurring = subscription.items.data[0]?.price.recurring;
      if (
        recurring?.interval === "year" ||
        (recurring?.interval === "month" && recurring.interval_count === 12)
      ) {
        subscriptionCycle = "yearly";
      } else if (
        recurring?.interval === "month" &&
        recurring.interval_count === 1
      ) {
        subscriptionCycle = "monthly";
      }
      if (includeDiscount) discount = readSubscriptionDiscount(subscription);
    } catch {
      // The local plan is still authoritative for app access when Stripe
      // is unreachable. Leave provider-only fields unknown.
    }
  }

  const subscription = team.razorpaySubscription;
  const razorpay =
    subscription && !ended(subscription.status) && !team.subscriptionId
      ? {
          tier: subscription.tier,
          status: subscription.status,
          cancelAtEnd: subscription.cancelAtEnd,
          refunded: Boolean(
            subscription.refundedThrough &&
            subscription.refundedThrough > new Date() &&
            team.plan === "free",
          ),
        }
      : null;
  return res.status(200).json({
    canManageBilling: role === "ADMIN",
    razorpayEnabled: razorpayEnabled() && !team.subscriptionId,
    razorpay,
    plan: team.plan,
    startsAt: team.startsAt,
    endsAt: team.endsAt,
    pausedAt: team.pausedAt,
    pauseStartsAt: team.pauseStartsAt,
    pauseEndsAt: team.pauseEndsAt,
    cancelledAt: team.cancelledAt,
    trialEndsAt: team.plan.split("+").includes("drtrial")
      ? (team.trialEndsAt ??
        new Date(
          (team.trialStartedAt ?? team.createdAt).getTime() + 7 * 86_400_000,
        ))
      : null,
    isPaused: isTeamPaused(team),
    isCustomer: Boolean(team.stripeId),
    subscriptionCycle,
    discount,
  });
});
