import {
  BUSINESS_PLAN_LIMITS,
  FREE_PLAN_LIMITS,
  PRO_PLAN_LIMITS,
} from "@/ee/limits/constants";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

import prisma from "@/lib/prisma";

export type Tier = "pro" | "agency";
export class BillingConflict extends Error {}

export function razorpayEnabled() {
  const {
    RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET,
    RAZORPAY_PRO_PLAN_ID,
    RAZORPAY_AGENCY_PLAN_ID,
  } = process.env;
  return Boolean(
    RAZORPAY_KEY_ID &&
    RAZORPAY_KEY_SECRET &&
    RAZORPAY_WEBHOOK_SECRET &&
    RAZORPAY_PRO_PLAN_ID &&
    RAZORPAY_AGENCY_PLAN_ID &&
    RAZORPAY_PRO_PLAN_ID !== RAZORPAY_AGENCY_PLAN_ID,
  );
}

export function verifySignature(raw: Buffer, signature: string | null) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !signature || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

const subscription = z.object({
  id: z.string().regex(/^sub_[A-Za-z0-9]+$/),
  plan_id: z.string(),
  status: z.enum([
    "created",
    "authenticated",
    "active",
    "pending",
    "halted",
    "cancelled",
    "completed",
    "expired",
    "paused",
  ]),
  current_start: z.number().int().nullable(),
  current_end: z.number().int().nullable(),
  paid_count: z.number().int().nonnegative(),
  short_url: z.string().url().nullish(),
});

async function provider(path: string, body?: object): Promise<unknown> {
  const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET } = process.env;
  if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET)
    throw new Error("Missing billing credentials");
  const auth = Buffer.from(
    RAZORPAY_KEY_ID + ":" + RAZORPAY_KEY_SECRET,
  ).toString("base64");
  const response = await fetch("https://api.razorpay.com/v1" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Basic " + auth,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) throw new Error("Payment provider unavailable");
  return response.json();
}

async function request(path: string, body?: object) {
  return subscription.parse(await provider("/subscriptions" + path, body));
}

// Verify the original charge and its invoice. An old refund must not
// revoke a later renewal, and a partial refund leaves access unchanged.
export async function applyRefund(paymentId: string) {
  if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) throw new Error("Invalid payment");
  const payment = z
    .object({
      id: z.literal(paymentId),
      invoice_id: z
        .string()
        .regex(/^inv_[A-Za-z0-9]+$/)
        .nullish(),
      amount: z.number().int().positive(),
      amount_refunded: z.number().int().nonnegative(),
    })
    .parse(await provider("/payments/" + paymentId));
  if (!payment.invoice_id || payment.amount_refunded !== payment.amount) return;
  const invoice = z
    .object({
      id: z.literal(payment.invoice_id),
      payment_id: z.literal(paymentId),
      subscription_id: z
        .string()
        .regex(/^sub_[A-Za-z0-9]+$/)
        .nullish(),
      billing_end: z.number().int().positive().nullish(),
    })
    .parse(await provider("/invoices/" + payment.invoice_id));
  if (!invoice.subscription_id || !invoice.billing_end) return;
  const record = await prisma.razorpaySubscription.findUnique({
    where: { subscriptionId: invoice.subscription_id },
    select: { teamId: true },
  });
  if (record)
    await syncSubscription(
      record.teamId,
      invoice.subscription_id,
      false,
      new Date(invoice.billing_end * 1000),
    );
}

export function ended(status: string) {
  return ["cancelled", "completed", "expired"].includes(status);
}

export async function checkout(teamId: string, tier: Tier) {
  if (!razorpayEnabled()) throw new BillingConflict("Razorpay is unavailable.");
  const planId =
    tier === "pro"
      ? process.env.RAZORPAY_PRO_PLAN_ID!
      : process.env.RAZORPAY_AGENCY_PLAN_ID!;
  return prisma.$transaction(
    async (tx) => {
      // Serialize competing admin clicks and resume the same pending checkout.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(1, hashtext(${teamId}))::text`;
      await tx.$queryRaw`SELECT id FROM "Team" WHERE id = ${teamId} FOR UPDATE`;
      const team = await tx.team.findUniqueOrThrow({
        where: { id: teamId },
        select: {
          plan: true,
          subscriptionId: true,
          pauseStartsAt: true,
          razorpaySubscription: true,
          planQuota: true,
        },
      });
      if (
        team.subscriptionId ||
        team.plan !== "free" ||
        team.pauseStartsAt ||
        (team.planQuota && team.planQuota.planTier !== "FREE")
      )
        throw new BillingConflict(
          "Only a free workspace without an existing subscription can start checkout.",
        );
      const existing = team.razorpaySubscription;
      if (existing && !ended(existing.status)) {
        if (
          existing.tier === tier &&
          existing.status === "created" &&
          existing.checkoutUrl &&
          existing.expiresAt > new Date()
        )
          return existing.checkoutUrl;
        throw new BillingConflict(
          "A subscription is already in progress. Refresh its status before starting another.",
        );
      }
      const expires = Math.floor(Date.now() / 1000) + 1800;
      const result = await request("", {
        plan_id: planId,
        total_count: 120,
        quantity: 1,
        customer_notify: true,
        expire_by: expires,
        notes: { teamId },
      });
      if (
        result.plan_id !== planId ||
        result.status !== "created" ||
        !result.short_url
      )
        throw new Error("Invalid checkout");
      const url = new URL(result.short_url);
      if (
        url.protocol !== "https:" ||
        !["rzp.io", "rzp.io.in", "razorpay.com", "rzp.in"].some(
          (host) => url.hostname === host || url.hostname.endsWith("." + host),
        )
      )
        throw new Error("Invalid checkout URL");
      const record = {
        subscriptionId: result.id,
        tier,
        planId,
        status: result.status,
        checkoutUrl: result.short_url,
        expiresAt: new Date(expires * 1000),
        paidThrough: null,
        refundedThrough: null,
        cancelAtEnd: false,
      };
      await tx.razorpaySubscription.upsert({
        where: { teamId },
        create: { teamId, ...record },
        update: record,
      });
      return result.short_url;
    },
    { timeout: 12000 },
  );
}

// A webhook is only a notification. Fetch the current provider state while
// holding the team lock so delayed events cannot resurrect an old entitlement.
export async function syncSubscription(
  teamId: string,
  expectedId?: string,
  cancel = false,
  refundEnd?: Date,
) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(1, hashtext(${teamId}))::text`;
      await tx.$queryRaw`SELECT id FROM "Team" WHERE id = ${teamId} FOR UPDATE`;
      const team = await tx.team.findUnique({
        where: { id: teamId },
        select: {
          plan: true,
          subscriptionId: true,
          razorpaySubscription: true,
          planQuota: true,
        },
      });
      const row = team?.razorpaySubscription;
      if (
        !team ||
        !row ||
        (expectedId && expectedId !== row.subscriptionId) ||
        ended(row.status)
      )
        return;
      const id = encodeURIComponent(row.subscriptionId);
      if (cancel && row.cancelAtEnd) return;
      const atEnd = row.status === "active";
      const state = cancel
        ? await request("/" + id + "/cancel", { cancel_at_cycle_end: atEnd })
        : await request("/" + id);
      if (state.id !== row.subscriptionId || state.plan_id !== row.planId)
        throw new Error("Subscription mismatch");
      const now = new Date();
      const through = state.current_end
        ? new Date(state.current_end * 1000)
        : null;
      const refundedThrough =
        refundEnd && (!row.refundedThrough || refundEnd > row.refundedThrough)
          ? refundEnd
          : row.refundedThrough;
      const refunded = !!(
        through &&
        refundedThrough &&
        through <= refundedThrough
      );
      const paid =
        !refunded &&
        state.status === "active" &&
        state.paid_count > 0 &&
        through &&
        through > now;
      const plan = row.tier === "agency" ? "business" : "pro";
      await tx.razorpaySubscription.update({
        where: { teamId },
        data: {
          status: state.status,
          refundedThrough,
          checkoutUrl: state.status === "created" ? row.checkoutUrl : null,
          cancelAtEnd:
            !ended(state.status) && (row.cancelAtEnd || (cancel && atEnd)),
          paidThrough: paid ? through : row.paidThrough,
        },
      });
      // Do not overwrite Stripe or a manually provisioned higher tier.
      if (
        team.subscriptionId ||
        (team.plan !== "free" && (team.plan !== plan || !row.paidThrough))
      )
        return;
      // Keep buyer purchases separate. Only the owner of a metered subscription
      // may revoke it. Never reset usage on renewal or duplicate delivery.
      const quota = team.planQuota;
      if (
        quota &&
        quota.planTier !== "FREE" &&
        (quota.billingProvider !== "RAZORPAY" ||
          quota.externalSubId !== row.subscriptionId)
      )
        throw new BillingConflict(
          "Another provider owns the current metered subscription.",
        );
      if (paid) {
        const planTier = row.tier === "agency" ? "AGENCY" : "PRO";
        const entitlement = {
          planTier,
          billingProvider: "RAZORPAY",
          externalSubId: row.subscriptionId,
        };
        if (
          !quota ||
          quota.planTier !== planTier ||
          quota.externalSubId !== row.subscriptionId ||
          quota.billingProvider !== "RAZORPAY"
        )
          await tx.teamPlanQuota.upsert({
            where: { teamId },
            create: { teamId, ...entitlement },
            update: { ...entitlement, version: { increment: 1 } },
          });
        await tx.team.update({
          where: { id: teamId },
          data: {
            plan,
            limits:
              row.tier === "agency" ? BUSINESS_PLAN_LIMITS : PRO_PLAN_LIMITS,
            startsAt: state.current_start
              ? new Date(state.current_start * 1000)
              : now,
            endsAt: through,
            cancelledAt: null,
          },
        });
      } else if (
        row.paidThrough &&
        team.plan === plan &&
        (refunded ||
          ended(state.status) ||
          state.status === "paused" ||
          row.paidThrough <= now)
      ) {
        await tx.teamPlanQuota.updateMany({
          where: {
            teamId,
            billingProvider: "RAZORPAY",
            externalSubId: row.subscriptionId,
          },
          data: {
            planTier: "FREE",
            billingProvider: null,
            externalSubId: null,
            version: { increment: 1 },
          },
        });
        await tx.team.update({
          where: { id: teamId },
          data: {
            plan: "free",
            limits: FREE_PLAN_LIMITS,
            startsAt: null,
            endsAt: null,
            cancelledAt: now,
          },
        });
      }
    },
    { timeout: 12000 },
  );
}
