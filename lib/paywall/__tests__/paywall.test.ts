import {
  handleCheckViewerPaywallAccess,
  handleStartPaywallCheckout,
} from "@/app/api/v2/paywall/checkout/handlers";
import {
  handleDisableLinkPaywall,
  handleGetLinkPaywall,
  handleUpsertLinkPaywall,
} from "@/app/api/v2/paywall/links/[linkId]/handlers";
import { handlePaywallWebhook } from "@/app/api/v2/paywall/webhooks/[provider]/handlers";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { hashToken } from "@/lib/api/auth/token";
import {
  AuthDependencies,
  requireAuthenticatedTeamMember,
} from "@/lib/api/v2/docusend-auth";
import {
  signViewerEntitlementToken,
  verifyStripeWebhookSignature,
  verifyViewerEntitlementToken,
} from "@/lib/paywall/paywall-crypto";
import { InMemoryPaywallRepository } from "@/lib/paywall/paywall-repository";
import {
  PaywallService,
  PaywallServiceError,
  computePlatformFeeCents,
} from "@/lib/paywall/paywall-service";

const TEST_SIGNING_SECRET = "prod-paywall-signing-secret-32chars!";
const TEST_STRIPE_WEBHOOK_SECRET = "whsec_test_paywall_secret_123456";
const TEST_LEMON_WEBHOOK_SECRET = "lemon_test_secret_987654321";

function buildStripeHeader(
  rawBody: string,
  secret: string,
  tsSec: number,
): string {
  const sig = crypto
    .createHmac("sha256", secret)
    .update(`${tsSec}.${rawBody}`, "utf8")
    .digest("hex");
  return `t=${tsSec},v1=${sig}`;
}

function makeAuthDeps(opts: {
  sessionUserId?: string | null;
  memberships?: Record<
    string,
    { role: string; status: string; blockedAt: Date | null }
  >;
  tokens?: Record<
    string,
    {
      teamId: string;
      userId: string;
      subjectType: string;
      mode: string;
      scopes: string;
      expires: Date | null;
    }
  >;
}): AuthDependencies {
  return {
    async getSessionUserId() {
      return opts.sessionUserId ?? null;
    },
    async findRestrictedToken(hashedToken: string) {
      return opts.tokens?.[hashedToken] ?? null;
    },
    async findUserTeamMembership(userId: string, teamId: string) {
      return opts.memberships?.[`${userId}:${teamId}`] ?? null;
    },
  };
}

test("1. Auth guard rejects anonymous, spoofed headers, wrong-team, and blocked members", async () => {
  const authDeps = makeAuthDeps({
    sessionUserId: null,
    memberships: {
      "usr_blocked:team_a": {
        role: "ADMIN",
        status: "ACTIVE",
        blockedAt: new Date(),
      },
      "usr_other:team_b": { role: "ADMIN", status: "ACTIVE", blockedAt: null },
    },
  });

  // Spoofed x-tenant-id / x-rbac-roles headers must NEVER grant access
  const spoofedReq = new Request(
    "https://app.example.com/api/v2/paywall/links/lnk_1",
    {
      headers: {
        "x-tenant-id": "team_a",
        "x-actor-id": "usr_admin",
        "x-rbac-roles": "ADMIN",
      },
    },
  );
  await assert.rejects(
    () =>
      requireAuthenticatedTeamMember(spoofedReq, "team_a", ["ADMIN"], authDeps),
    (err: unknown) =>
      err instanceof Error &&
      ((err as { httpStatus?: number }).httpStatus === 403 ||
        (err as { httpStatus?: number }).httpStatus === 401),
  );

  // Blocked member rejected with 403
  const blockedDeps = makeAuthDeps({
    sessionUserId: "usr_blocked",
    memberships: {
      "usr_blocked:team_a": {
        role: "ADMIN",
        status: "ACTIVE",
        blockedAt: new Date(),
      },
    },
  });
  await assert.rejects(
    () =>
      requireAuthenticatedTeamMember(
        spoofedReq,
        "team_a",
        ["ADMIN"],
        blockedDeps,
      ),
    (err: unknown) =>
      err instanceof Error &&
      (err as { httpStatus?: number }).httpStatus === 403,
  );

  // Valid Bearer restricted token works for matching team and fails for wrong team
  const rawBearer = "pmk_live_valid_token_abc123";
  const tokenDeps = makeAuthDeps({
    memberships: {
      "usr_owner:team_a": { role: "ADMIN", status: "ACTIVE", blockedAt: null },
    },
    tokens: {
      [hashToken(rawBearer)]: {
        teamId: "team_a",
        userId: "usr_owner",
        subjectType: "user",
        mode: "live",
        scopes: "apis.all",
        expires: null,
      },
    },
  });
  const bearerReq = new Request(
    "https://app.example.com/api/v2/paywall/links/lnk_1",
    {
      headers: { authorization: `Bearer ${rawBearer}` },
    },
  );
  const ctx = await requireAuthenticatedTeamMember(
    bearerReq,
    "team_a",
    ["ADMIN"],
    tokenDeps,
  );
  assert.equal(ctx.authMethod, "restricted_token");
  assert.equal(ctx.teamId, "team_a");

  await assert.rejects(
    () =>
      requireAuthenticatedTeamMember(bearerReq, "team_b", ["ADMIN"], tokenDeps),
    (err: unknown) =>
      err instanceof Error &&
      (err as { httpStatus?: number }).httpStatus === 403,
  );
});

test("2. Owner CRUD handlers enforce NextAuth + UserTeam RBAC and persist paywall config", async () => {
  const repo = new InMemoryPaywallRepository();
  repo.seedLink({
    id: "lnk_pro_1",
    teamId: "team_alpha",
    documentId: "doc_1",
    dataroomId: null,
    name: "Series A Deck",
    isArchived: false,
    deletedAt: null,
  });

  const adminAuth = makeAuthDeps({
    sessionUserId: "usr_admin",
    memberships: {
      "usr_admin:team_alpha": {
        role: "ADMIN",
        status: "ACTIVE",
        blockedAt: null,
      },
    },
  });
  const memberAuth = makeAuthDeps({
    sessionUserId: "usr_member",
    memberships: {
      "usr_member:team_alpha": {
        role: "MEMBER",
        status: "ACTIVE",
        blockedAt: null,
      },
    },
  });

  // MEMBER cannot mutate paywall config (403)
  const forbiddenPut = await handleUpsertLinkPaywall(
    new Request("https://app.example.com/api/v2/paywall/links/lnk_pro_1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        provider: "STRIPE_CONNECT",
        priceCents: 4900,
        currency: "USD",
        platformFeeBps: 300,
        stripeConnectAccountId: "acct_12345ABC",
      }),
    }),
    { params: { linkId: "lnk_pro_1" } },
    { repository: repo, authDeps: memberAuth },
  );
  assert.equal(forbiddenPut.status, 403);

  // ADMIN saves Stripe Connect paywall config (200)
  const okPut = await handleUpsertLinkPaywall(
    new Request("https://app.example.com/api/v2/paywall/links/lnk_pro_1", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        provider: "STRIPE_CONNECT",
        priceCents: 4900,
        currency: "USD",
        platformFeeBps: 300,
        stripeConnectAccountId: "acct_12345ABC",
        headline: "Unlock Full Research Report",
      }),
    }),
    { params: { linkId: "lnk_pro_1" } },
    { repository: repo, authDeps: adminAuth },
  );
  assert.equal(okPut.status, 200);
  const putBody = (await okPut.json()) as {
    data: { priceCents: number; enabled: boolean };
  };
  assert.equal(putBody.data.priceCents, 4900);
  assert.equal(putBody.data.enabled, true);

  // MEMBER can read config + revenue summary (200)
  const okGet = await handleGetLinkPaywall(
    new Request("https://app.example.com/api/v2/paywall/links/lnk_pro_1"),
    { params: { linkId: "lnk_pro_1" } },
    { repository: repo, authDeps: memberAuth },
  );
  assert.equal(okGet.status, 200);

  // ADMIN disables paywall (200)
  const okDel = await handleDisableLinkPaywall(
    new Request("https://app.example.com/api/v2/paywall/links/lnk_pro_1", {
      method: "DELETE",
    }),
    { params: { linkId: "lnk_pro_1" } },
    { repository: repo, authDeps: adminAuth },
  );
  assert.equal(okDel.status, 200);
  const delBody = (await okDel.json()) as { data: { enabled: boolean } };
  assert.equal(delBody.data.enabled, false);
});

test("3. Stripe Connect Checkout, cryptographic webhook, idempotency, entitlement cookie, and refund revocation", async () => {
  const repo = new InMemoryPaywallRepository();
  repo.seedLink({
    id: "lnk_paid_1",
    teamId: "team_alpha",
    documentId: "doc_paid",
    dataroomId: null,
    name: "Paid Research",
    isArchived: false,
    deletedAt: null,
  });
  await repo.upsertConfig("team_alpha", "lnk_paid_1", {
    enabled: true,
    provider: "STRIPE_CONNECT",
    priceCents: 10_000,
    currency: "USD",
    billingInterval: "ONE_TIME",
    platformFeeBps: 400,
    stripeConnectAccountId: "acct_999Connect",
    headline: "Q4 Market Model",
  });

  let capturedBody = "";
  const mockFetch: typeof fetch = async (_url, init) => {
    capturedBody = String(init?.body || "");
    return new Response(
      JSON.stringify({
        id: "cs_test_001",
        url: "https://checkout.stripe.com/c/pay/cs_test_001",
        payment_intent: "pi_test_001",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const nowMs = 1_760_000_000_000;
  const service = new PaywallService({
    repository: repo,
    fetchFn: mockFetch,
    stripeSecretKey: "sk_test_1234567890",
    stripeWebhookSecret: TEST_STRIPE_WEBHOOK_SECRET,
    signingSecret: TEST_SIGNING_SECRET,
    nowFn: () => nowMs,
  });

  // 3a. Viewer blocked before payment
  const preAccessRes = await handleCheckViewerPaywallAccess(
    new Request(
      "https://app.example.com/api/v2/paywall/checkout?linkId=lnk_paid_1",
    ),
    { service },
  );
  const preAccess = (await preAccessRes.json()) as {
    data: { hasAccess: boolean; requiresPayment: boolean };
  };
  assert.equal(preAccess.data.hasAccess, false);
  assert.equal(preAccess.data.requiresPayment, true);

  // 3b. Start Stripe Connect Checkout and verify 4% platform fee (400 cents)
  const checkoutRes = await handleStartPaywallCheckout(
    new Request("https://app.example.com/api/v2/paywall/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        linkId: "lnk_paid_1",
        buyerEmail: "buyer@fund.com",
        successUrl: "https://app.example.com/view/lnk_paid_1?paid=1",
        cancelUrl: "https://app.example.com/view/lnk_paid_1",
      }),
    }),
    { service },
  );
  assert.equal(checkoutRes.status, 200);
  assert.equal(computePlatformFeeCents(10_000, 400), 400);
  assert.ok(capturedBody.includes("application_fee_amount%5D=400"));
  assert.ok(capturedBody.includes("destination%5D=acct_999Connect"));

  // 3c. Reject tampered Stripe webhook signature (401)
  const completedPayload = JSON.stringify({
    id: "evt_paid_001",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test_001",
        payment_intent: "pi_test_001",
        payment_status: "paid",
        currency: "usd",
        amount_total: 10000,
      },
    },
  });
  const badSigRes = await handlePaywallWebhook(
    new Request("https://app.example.com/api/v2/paywall/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": "t=1760000000,v1=deadbeef" },
      body: completedPayload,
    }),
    { params: { provider: "stripe" } },
    { service },
  );
  assert.equal(badSigRes.status, 401);

  // 3d. Valid Stripe webhook marks purchase PAID; duplicate callback is safely ignored
  const validSig = buildStripeHeader(
    completedPayload,
    TEST_STRIPE_WEBHOOK_SECRET,
    Math.floor(nowMs / 1000),
  );
  const okWebhook = await handlePaywallWebhook(
    new Request("https://app.example.com/api/v2/paywall/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": validSig },
      body: completedPayload,
    }),
    { params: { provider: "stripe" } },
    { service },
  );
  assert.equal(okWebhook.status, 200);
  const wh1 = (await okWebhook.json()) as {
    data: { action: string; duplicate: boolean };
  };
  assert.equal(wh1.data.action, "PURCHASE_MARKED_PAID");
  assert.equal(wh1.data.duplicate, false);

  const dupWebhook = await handlePaywallWebhook(
    new Request("https://app.example.com/api/v2/paywall/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": validSig },
      body: completedPayload,
    }),
    { params: { provider: "stripe" } },
    { service },
  );
  const whDup = (await dupWebhook.json()) as { data: { duplicate: boolean } };
  assert.equal(whDup.data.duplicate, true);

  // 3e. Buyer unlocks via returning checkout call -> receives signed HttpOnly cookie
  const receipt = checkoutRes.headers.get("set-cookie");
  assert.ok(receipt);
  const unlockRes = await handleStartPaywallCheckout(
    new Request("https://app.example.com/api/v2/paywall/checkout", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: receipt.split(";")[0],
      },
      body: JSON.stringify({
        linkId: "lnk_paid_1",
        buyerEmail: "buyer@fund.com",
      }),
    }),
    { service },
  );
  const setCookie = unlockRes.headers.get("set-cookie") || "";
  assert.ok(setCookie.includes("docusend_paywall_access="));
  assert.ok(setCookie.includes("HttpOnly"));

  const postAccessRes = await handleCheckViewerPaywallAccess(
    new Request(
      "https://app.example.com/api/v2/paywall/checkout?linkId=lnk_paid_1",
      {
        headers: { cookie: setCookie.split(";")[0] },
      },
    ),
    { service },
  );
  const postAccess = (await postAccessRes.json()) as {
    data: { hasAccess: boolean };
  };
  assert.equal(postAccess.data.hasAccess, true);

  // 3f. Owner revenue dashboard reflects gross/fee/net
  const ownerSummary = await service.getOwnerLinkPaywall(
    "team_alpha",
    "lnk_paid_1",
  );
  assert.equal(ownerSummary.revenue.totalGrossCents, 10_000);
  assert.equal(ownerSummary.revenue.totalPlatformFeeCents, 400);
  assert.equal(ownerSummary.revenue.totalNetCents, 9_600);
  assert.equal(ownerSummary.revenue.activeBuyers, 1);

  // 3g. Refund webhook immediately revokes viewer entitlement even with valid cookie
  const refundPayload = JSON.stringify({
    id: "evt_refund_001",
    type: "charge.refunded",
    data: { object: { id: "ch_1", payment_intent: "pi_test_001" } },
  });
  const refundSig = buildStripeHeader(
    refundPayload,
    TEST_STRIPE_WEBHOOK_SECRET,
    Math.floor(nowMs / 1000),
  );
  const refundRes = await handlePaywallWebhook(
    new Request("https://app.example.com/api/v2/paywall/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": refundSig },
      body: refundPayload,
    }),
    { params: { provider: "stripe" } },
    { service },
  );
  assert.equal(refundRes.status, 200);

  const revokedAccessRes = await handleCheckViewerPaywallAccess(
    new Request(
      "https://app.example.com/api/v2/paywall/checkout?linkId=lnk_paid_1",
      {
        headers: { cookie: setCookie.split(";")[0] },
      },
    ),
    { service },
  );
  const revokedAccess = (await revokedAccessRes.json()) as {
    data: { hasAccess: boolean; reason: string };
  };
  assert.equal(revokedAccess.data.hasAccess, false);
  assert.equal(revokedAccess.data.reason, "ENTITLEMENT_REVOKED_OR_EXPIRED");
});

test("4. Gumroad license verification, Lemon Squeezy HMAC webhook, and expired Stripe timestamp rejection", async () => {
  const repo = new InMemoryPaywallRepository();
  repo.seedLink({
    id: "lnk_gum_1",
    teamId: "team_gum",
    documentId: "doc_gum",
    dataroomId: null,
    name: "Creator Ebook",
    isArchived: false,
    deletedAt: null,
  });
  await repo.upsertConfig("team_gum", "lnk_gum_1", {
    enabled: true,
    provider: "GUMROAD",
    priceCents: 2900,
    currency: "USD",
    billingInterval: "ONE_TIME",
    platformFeeBps: 200,
    externalProductId: "gum_prod_42",
  });

  const mockGumroadFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        success: true,
        purchase: {
          id: "gum_purch_99",
          email: "reader@example.com",
          refunded: false,
          chargebacked: false,
          subscription_ended_at: null,
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  const service = new PaywallService({
    repository: repo,
    fetchFn: mockGumroadFetch,
    lemonSqueezyWebhookSecret: TEST_LEMON_WEBHOOK_SECRET,
    signingSecret: TEST_SIGNING_SECRET,
  });

  const res = await handleStartPaywallCheckout(
    new Request("https://app.example.com/api/v2/paywall/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        linkId: "lnk_gum_1",
        buyerEmail: "reader@example.com",
        gumroadLicenseKey: "AAAA-BBBB-CCCC-DDDD",
      }),
    }),
    { service },
  );
  assert.equal(res.status, 200);
  assert.ok(
    (res.headers.get("set-cookie") || "").includes("docusend_paywall_access="),
  );

  // Expired Stripe signature timestamp (>300s old) is rejected
  const staleCheck = verifyStripeWebhookSignature(
    '{"id":"evt_old"}',
    buildStripeHeader('{"id":"evt_old"}', TEST_STRIPE_WEBHOOK_SECRET, 1_000),
    TEST_STRIPE_WEBHOOK_SECRET,
    1_760_000_000_000,
  );
  assert.equal(staleCheck.valid, false);
  assert.equal(staleCheck.reason, "STRIPE_SIGNATURE_TIMESTAMP_OUT_OF_RANGE");

  // Lemon Squeezy HMAC-SHA256 webhook verification
  const lemonBody = JSON.stringify({
    meta: { event_id: "ls_evt_1", event_name: "order_created" },
    data: { id: "ls_ord_1" },
  });
  const lemonSig = crypto
    .createHmac("sha256", TEST_LEMON_WEBHOOK_SECRET)
    .update(lemonBody, "utf8")
    .digest("hex");
  const lsRes = await handlePaywallWebhook(
    new Request(
      "https://app.example.com/api/v2/paywall/webhooks/lemon_squeezy",
      {
        method: "POST",
        headers: { "x-signature": lemonSig },
        body: lemonBody,
      },
    ),
    { params: { provider: "lemon_squeezy" } },
    { service },
  );
  assert.equal(lsRes.status, 200);
});

test("5. Viewer entitlement token rejects tampering, wrong linkId, and expiry; App Router routes export only HTTP verbs", () => {
  const token = signViewerEntitlementToken(
    {
      linkId: "lnk_1",
      purchaseId: "pwp_1",
      buyerEmail: "alice@example.com",
      exp: 2_000_000_000,
    },
    TEST_SIGNING_SECRET,
  );
  assert.ok(
    verifyViewerEntitlementToken(
      token,
      "lnk_1",
      1_760_000_000_000,
      TEST_SIGNING_SECRET,
    ),
  );
  assert.equal(
    verifyViewerEntitlementToken(
      token,
      "lnk_other",
      1_760_000_000_000,
      TEST_SIGNING_SECRET,
    ),
    null,
  );
  assert.equal(
    verifyViewerEntitlementToken(
      `${token}0`,
      "lnk_1",
      1_760_000_000_000,
      TEST_SIGNING_SECRET,
    ),
    null,
  );
  assert.equal(
    verifyViewerEntitlementToken(
      token,
      "lnk_1",
      2_100_000_000_000,
      TEST_SIGNING_SECRET,
    ),
    null,
  );

  // App Router route export hygiene guard
  const routeFiles = [
    "app/api/v2/paywall/links/[linkId]/route.ts",
    "app/api/v2/paywall/checkout/route.ts",
    "app/api/v2/paywall/webhooks/[provider]/route.ts",
  ];
  const allowed = new Set([
    "dynamic",
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "HEAD",
    "OPTIONS",
  ]);
  for (const rf of routeFiles) {
    const content = fs.readFileSync(path.join(process.cwd(), rf), "utf8");
    const matches = Array.from(
      content.matchAll(
        /^export\s+(?:async\s+)?(?:function|const|let|var|class|type|interface)\s+(\w+)/gm,
      ),
    );
    for (const m of matches) {
      assert.ok(allowed.has(m[1]), `Disallowed export ${m[1]} in ${rf}`);
    }
  }
});

test("6. Checkout handler validates missing linkId and malformed JSON cleanly", async () => {
  const repo = new InMemoryPaywallRepository();
  const service = new PaywallService({
    repository: repo,
    signingSecret: TEST_SIGNING_SECRET,
  });

  const missingLinkRes = await handleCheckViewerPaywallAccess(
    new Request("https://app.example.com/api/v2/paywall/checkout"),
    { service },
  );
  assert.equal(missingLinkRes.status, 400);

  const badJsonRes = await handleStartPaywallCheckout(
    new Request("https://app.example.com/api/v2/paywall/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not-valid-json",
    }),
    { service },
  );
  assert.equal(badJsonRes.status, 400);
});

test("paywall ownership and setup errors do not create a configuration or checkout", async () => {
  const repo = new InMemoryPaywallRepository();
  repo.seedLink({
    id: "link-a",
    teamId: "team-a",
    documentId: "doc-a",
    dataroomId: null,
    name: "Fixture",
    isArchived: false,
    deletedAt: null,
  });
  const service = new PaywallService({
    repository: repo,
    fetchFn: async () => assert.fail("Unexpected provider call"),
  });
  const error = (status: number, code: string) => (e: unknown) =>
    e instanceof PaywallServiceError &&
    e.httpStatus === status &&
    e.code === code;
  await assert.rejects(
    () => service.getOwnerLinkPaywall("team-a", "missing"),
    error(404, "LINK_NOT_FOUND"),
  );
  await assert.rejects(
    () => service.getOwnerLinkPaywall("team-b", "link-a"),
    error(403, "CROSS_TEAM_LINK_FORBIDDEN"),
  );
  await assert.rejects(
    () => service.upsertOwnerLinkPaywall("team-b", "link-a", {}),
    error(403, "CROSS_TEAM_LINK_FORBIDDEN"),
  );
  await assert.rejects(
    () =>
      service.upsertOwnerLinkPaywall("team-a", "link-a", { priceCents: -1 }),
    error(400, "INVALID_PAYWALL_CONFIG"),
  );
  await assert.rejects(
    () =>
      service.upsertOwnerLinkPaywall("team-a", "link-a", { priceCents: 1000 }),
    error(400, "MISSING_STRIPE_CONNECT_ACCOUNT"),
  );
  await assert.rejects(
    () =>
      service.upsertOwnerLinkPaywall("team-a", "link-a", {
        priceCents: 1000,
        provider: "LEMON_SQUEEZY",
      }),
    error(400, "UNAVAILABLE_CHECKOUT"),
  );
  await assert.rejects(
    () =>
      service.upsertOwnerLinkPaywall("team-a", "link-a", {
        provider: "GUMROAD",
        priceCents: 1000,
      }),
    error(400, "MISSING_EXTERNAL_PRODUCT_ID"),
  );
  await assert.rejects(
    () => service.disableOwnerLinkPaywall("team-b", "link-a"),
    error(403, "CROSS_TEAM_LINK_FORBIDDEN"),
  );
  await assert.rejects(
    () => service.disableOwnerLinkPaywall("team-a", "link-a"),
    error(404, "PAYWALL_CONFIG_NOT_FOUND"),
  );
  await assert.rejects(
    () =>
      service.startCheckoutOrUnlock({ linkId: "link-a", buyerEmail: "bad" }),
    error(400, "INVALID_CHECKOUT_INPUT"),
  );
  assert.equal(repo.configs.size, 0);
  assert.equal(repo.purchases.size, 0);
});
