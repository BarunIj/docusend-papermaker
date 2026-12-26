import assert from "node:assert/strict";
import test from "node:test";

import { PrismaPaywallRepository } from "../paywall-repository";

test("paywall persistence queries keep ownership, payment state, and event receipts explicit", async () => {
  const teamId = "team-a";
  const linkId = "link-a";
  const buyerEmail = "buyer@example.invalid";
  const checkoutId = "checkout-a";
  const paymentId = "payment-a";
  const eventId = "provider-event-a";
  const input = {
    enabled: true,
    provider: "STRIPE_CONNECT",
    priceCents: 2000,
    currency: "USD",
    billingInterval: "ONE_TIME",
    platformFeeBps: 300,
    stripeConnectAccountId: "acct_Fixture",
  } as const;
  const fields = {
    ...input,
    stripePriceId: null,
    externalProductId: null,
    headline: null,
    description: null,
  };
  const config = { id: "config-a", teamId, linkId, ...fields };
  const purchase = { id: "purchase-a", linkId, buyerEmail };
  const link = { id: linkId, teamId };
  const event = {
    provider: "STRIPE_CONNECT",
    externalEventId: eventId,
    eventType: "checkout.completed",
    payloadHash: "fixture",
    status: "processed",
  } as const;
  const receipt = { ...event, id: "receipt-a" };
  const record =
    <T>(expected: unknown, value: T) =>
    async (args: unknown) => {
      assert.deepEqual(args, expected);
      return value;
    };
  const reads: unknown[] = [];
  const first: unknown[] = [];
  const configReads: unknown[] = [];
  let enabled = config.enabled as boolean;
  const patch = {
    status: "REVOKED",
    revokedAt: new Date("2026-01-01T00:00:00Z"),
  } as const;

  const repository = new PrismaPaywallRepository({
    link: {
      findUnique: record(
        {
          where: { id: linkId },
          select: {
            id: true,
            teamId: true,
            documentId: true,
            document: { select: { type: true } },
            dataroomId: true,
            name: true,
            isArchived: true,
            deletedAt: true,
          },
        },
        link,
      ),
    },
    paywallConfig: {
      async findUnique(args: unknown) {
        configReads.push(args);
        return { ...config, enabled };
      },
      upsert: record(
        {
          where: { linkId },
          create: { ...fields, teamId, linkId },
          update: fields,
        },
        config,
      ),
      async updateMany(args: { where: { teamId: string; linkId: string } }) {
        assert.deepEqual(args, {
          where: { teamId: args.where.teamId, linkId },
          data: { enabled: false },
        });
        if (args.where.teamId !== teamId) return { count: 0 };
        enabled = false;
        return { count: 1 };
      },
    },
    paywallPurchase: {
      async findUnique(args: unknown) {
        reads.push(args);
        return purchase;
      },
      async findFirst(args: unknown) {
        first.push(args);
        return purchase;
      },
      findMany: record({ where: { linkId }, orderBy: { createdAt: "desc" } }, [
        purchase,
      ]),
      update: record(
        { where: { id: purchase.id }, data: patch },
        { ...purchase, ...patch },
      ),
    },
    paywallWebhookEvent: {
      findUnique: record({ where: { externalEventId: eventId } }, receipt),
      create: record({ data: event }, receipt),
    },
  });

  assert.deepEqual(await repository.findLinkById(linkId), link);
  assert.deepEqual(await repository.findConfigByLinkId(linkId), config);
  assert.deepEqual(
    await repository.upsertConfig(teamId, linkId, input),
    config,
  );
  assert.equal(await repository.disableConfig("team-b", linkId), null);
  assert.deepEqual(await repository.disableConfig(teamId, linkId), {
    ...config,
    enabled: false,
  });
  assert.deepEqual(configReads, [{ where: { linkId } }, { where: { linkId } }]);
  assert.deepEqual(await repository.findPurchaseById(purchase.id), purchase);
  assert.deepEqual(
    await repository.findPurchaseByCheckoutId(checkoutId),
    purchase,
  );
  assert.deepEqual(reads, [
    { where: { id: purchase.id } },
    { where: { externalCheckoutId: checkoutId } },
  ]);
  assert.deepEqual(
    await repository.findPurchaseByPaymentIntentId(paymentId),
    purchase,
  );
  assert.deepEqual(
    await repository.findActivePurchaseForBuyer(
      linkId,
      buyerEmail.toUpperCase(),
    ),
    purchase,
  );
  assert.deepEqual(first, [
    { where: { externalPaymentIntentId: paymentId } },
    {
      where: { linkId, buyerEmail, status: "PAID", revokedAt: null },
      orderBy: { createdAt: "desc" },
    },
  ]);
  assert.deepEqual(await repository.listPurchasesByLink(linkId), [purchase]);
  assert.equal(
    (await repository.updatePurchaseStatus(purchase.id, patch)).status,
    "REVOKED",
  );
  assert.deepEqual(await repository.findWebhookEvent(eventId), receipt);
  assert.deepEqual(await repository.recordWebhookEvent(event), receipt);
});
