import { z } from "zod";

const period = z.object({
  current_period_start: z.number().int().positive(),
  current_period_end: z.number().int().positive(),
});
const discount = z.object({
  end: z.number().int().nullish(),
  coupon: z.object({
    id: z.string(),
    percent_off: z.number().nullish(),
    amount_off: z.number().nullish(),
    duration: z.enum(["once", "repeating", "forever"]),
    duration_in_months: z.number().int().nullish(),
    valid: z.boolean(),
  }),
});
const recurringLine = z.object({
  price: z.object({
    recurring: z.object({
      interval: z.enum(["day", "week", "month", "year"]),
      interval_count: z.number().int().positive(),
    }),
  }),
});

/** Stripe 2024-06-20 returns periods on the subscription, while newer events
 * return periods on the subscription item. Validate both before writing dates. */
export function readSubscriptionPeriod(subscription: unknown, item: unknown) {
  for (const value of [subscription, item]) {
    const parsed = period.safeParse(value);
    if (
      parsed.success &&
      parsed.data.current_period_start < parsed.data.current_period_end
    ) {
      return {
        start: parsed.data.current_period_start,
        end: parsed.data.current_period_end,
      };
    }
  }
  throw new Error("Stripe subscription has no valid billing period");
}

export function readSubscriptionDiscount(subscription: unknown) {
  const result = z
    .object({ discount: discount.nullish() })
    .safeParse(subscription);
  if (!result.success || !result.data.discount) return null;

  const { coupon, end } = result.data.discount;
  return {
    couponId: coupon.id,
    percentOff: coupon.percent_off ?? undefined,
    amountOff: coupon.amount_off ?? undefined,
    duration: coupon.duration,
    durationInMonths: coupon.duration_in_months ?? undefined,
    valid: coupon.valid,
    end: end ?? undefined,
  };
}

export function isYearlyInvoiceLine(item: unknown) {
  const parsed = recurringLine.safeParse(item);
  if (!parsed.success) return false;
  const { interval, interval_count } = parsed.data.price.recurring;
  return interval === "year" || (interval === "month" && interval_count === 12);
}
