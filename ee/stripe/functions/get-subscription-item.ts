import { stripeInstance } from "..";
import {
  readSubscriptionDiscount,
  readSubscriptionPeriod,
} from "../subscription-shapes";

export interface SubscriptionDiscount {
  couponId: string;
  percentOff?: number;
  amountOff?: number;
  duration: string;
  durationInMonths?: number;
  valid: boolean;
  end?: number;
}

export default async function getSubscriptionItem(
  subscriptionId: string,
  isOldAccount: boolean,
) {
  const stripe = stripeInstance(isOldAccount);
  const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
    expand: ["discount.coupon"],
  });
  const subscriptionItem = subscription.items.data[0];

  if (!subscriptionItem)
    throw new Error("Stripe subscription has no line items");
  const { start, end } = readSubscriptionPeriod(subscription, subscriptionItem);

  return {
    id: subscriptionItem.id,
    currency: subscription.currency,
    recurring: subscriptionItem.price.recurring,
    currentPeriodStart: start,
    currentPeriodEnd: end,
    discount: readSubscriptionDiscount(subscription),
  };
}
