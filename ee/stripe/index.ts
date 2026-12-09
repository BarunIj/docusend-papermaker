import Stripe from "stripe";

const clients = new Map<boolean, Stripe>();
type StripeApiVersion = NonNullable<
  ConstructorParameters<typeof Stripe>[1]
>["apiVersion"];

export function stripeInstance(oldAccount = false) {
  const client = clients.get(oldAccount);
  if (client) return client;

  const secretKey = oldAccount
    ? (process.env.STRIPE_SECRET_KEY_LIVE_OLD ??
      process.env.STRIPE_SECRET_KEY_OLD)
    : (process.env.STRIPE_SECRET_KEY_LIVE ?? process.env.STRIPE_SECRET_KEY);
  if (!secretKey) throw new Error("Stripe billing is not configured");

  const stripe = new Stripe(secretKey, {
    // The SDK accepts older versions at runtime, but its configuration type
    // names only the latest version. Existing customers and webhooks still use
    // 2024-06-20. subscription-shapes.ts validates fields that changed since.
    apiVersion: "2024-06-20" as StripeApiVersion,
    appInfo: { name: "DocuSend PaperMaker", version: "0.1.0" },
    typescript: true,
  });
  clients.set(oldAccount, stripe);
  return stripe;
}

export async function cancelSubscription(
  customer?: string,
  isOldAccount: boolean = false,
) {
  if (!customer) return;

  try {
    const stripe = stripeInstance(isOldAccount);
    const subscriptionId = await stripe.subscriptions
      .list({
        customer,
      })
      .then((res) => res.data[0].id);

    return await stripe.subscriptions.update(subscriptionId, {
      cancel_at_period_end: true,
      cancellation_details: {
        comment: "Customer deleted their DocuSend PaperMaker instance.",
      },
    });
  } catch (error) {
    return;
  }
}
