const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHmac } = require("node:crypto");
const { PrismaClient } = require("@prisma/client");
const { hashToken } = require("@/lib/api/auth/token");
const { checkDatabase } = require("./policy.mjs");
checkDatabase(
  process.env.POSTGRES_PRISMA_URL,
  process.env.POSTGRES_PRISMA_URL_NON_POOLING,
);
const db = new PrismaClient();
globalThis.prisma = db;
for (const key of [
  "CRM_SYNC_ENCRYPTION_KEY",
  "DEAL_ROOM_SIGNING_SECRET",
  "DEAL_ROOM_CALLBACK_SECRET",
  "PAYWALL_TOKEN_SECRET",
  "STRIPE_SECRET_KEY",
  "STRIPE_PAYWALL_WEBHOOK_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
  "AGENCY_PORTAL_VERIFICATION_SECRET",
])
  process.env[key] = randomUUID();
const sign = (key, body) =>
  createHmac("sha256", process.env[key]).update(body).digest("hex");
const request = async (
  route,
  method,
  expected,
  params,
  body,
  headers = {},
  query = "",
) => {
  const response = await route[method](
    new Request("http://localhost:3000/api/v2/" + query, {
      method,
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve(params) },
  );
  const data = await response.json();
  assert.equal(
    response.status,
    expected,
    JSON.stringify(data.error ?? Object.keys(data)),
  );
  return { data, headers: response.headers };
};
async function fixture(t) {
  const { id: teamId } = await db.team.create({ data: { name: randomUUID() } });
  const { id: userId } = await db.user.create({
    data: { name: "Foundation", email: randomUUID() + "@example.invalid" },
  });
  t.after(async () => {
    for (const model of [
      "paywallConfig",
      "agencyPortalConfig",
      "crmConnection",
      "crmWebhookEndpoint",
      "crmDeliveryAttempt",
      "usageMeterEvent",
      "billingWebhookReceipt",
      "teamPlanQuota",
      "dealRoomStageEvent",
      "dealRoomSession",
      "dealRoom",
    ])
      await db[model].deleteMany({ where: { teamId } });
    await db.agencyClientWorkspace.deleteMany({
      where: { agencyTeamId: teamId },
    });
    await db.team.delete({ where: { id: teamId } });
    await db.user.delete({ where: { id: userId } });
  });
  await db.userTeam.create({
    data: { teamId, userId, role: "ADMIN", status: "ACTIVE" },
  });
  const raw = randomUUID();
  const key = await db.restrictedToken.create({
    data: {
      teamId,
      userId,
      name: "fixture",
      hashedKey: hashToken(raw),
      partialKey: raw.slice(-4),
      scopes: "apis.all",
    },
  });
  const headers = { authorization: "Bearer " + raw };
  const call = async (route, method, status, body, extra = {}, query = "") =>
    (
      await request(
        require("@/app/api/v2/teams/[teamId]/" + route + "/route"),
        method,
        status,
        { teamId },
        body,
        { ...headers, ...extra },
        query,
      )
    ).data;
  return { teamId, userId, key, headers, call };
}
test.after(() => db.$disconnect());

test("real hashed credentials respect scope, mode, tenant, membership and spoofing checks", async (t) => {
  const { call, teamId, userId, key, headers } = await fixture(t);
  const usage = "billing/usage";
  const denied = await call(usage, "GET", 401, undefined, {
    authorization: "Basic invalid",
  });
  assert.equal(denied.error.code, "INVALID_TOKEN");
  await call(usage, "GET", 401, undefined, { authorization: "Bearer invalid" });
  await call(usage, "GET", 403, undefined, { "x-actor-id": "" });
  await request(
    require("@/app/api/v2/teams/[teamId]/billing/usage/route"),
    "GET",
    403,
    { teamId: randomUUID() },
    undefined,
    headers,
  );
  const update = (data) =>
    db.restrictedToken.update({ where: { id: key.id }, data });
  for (const state of [
    { scopes: null },
    { scopes: "links.write" },
    { scopes: "apis.all", mode: "test" },
    { mode: "live", subjectType: "machine" },
  ]) {
    await update(state);
    await call(usage, "GET", 403);
  }
  await update({ subjectType: "user", scopes: "apis.read" });
  await call("agency-portal", "PUT", 403, { agencyName: "Denied" });
  assert.equal(await db.agencyPortalConfig.count({ where: { teamId } }), 0);
  assert.equal((await call(usage, "GET", 200)).planTier, "FREE");
  await update({ scopes: "apis.all" });
  const setMember = (data) =>
    db.userTeam.update({ where: { userId_teamId: { userId, teamId } }, data });
  await setMember({ role: "MANAGER" });
  assert.equal((await call(usage, "GET", 200)).teamId, teamId);
  await setMember({ role: "MEMBER" });
  await call("agency-portal/workspaces", "POST", 403, {});
  await setMember({ blockedAt: new Date() });
  await call(usage, "GET", 403);
  await db.userTeam.delete({ where: { userId_teamId: { userId, teamId } } });
  await call(usage, "GET", 403);
});

test("first link resolves a stored primary document and concurrent retries consume one final slot", async (t) => {
  const { teamId, userId, call } = await fixture(t);
  const post = (status, body) =>
    call("onboarding/first-link", "POST", status, body);
  for (const invalid of ["bad", null, [], {}, { documentTitle: "Valid" }])
    await post(400, invalid);
  const file = "deck.pdf";
  const { id: documentId } = await db.document.create({
    data: {
      teamId,
      ownerId: userId,
      name: file,
      file,
      versions: {
        create: { file, versionNumber: 1, isPrimary: true, fileSize: 4096 },
      },
    },
  });
  const data = {
    documentId,
    documentTitle: "Intro",
    fileName: file,
    fileSizeBytes: 4096,
    idempotencyKey: randomUUID(),
  };
  await post(400, { ...data, fileSizeBytes: 1 });
  await post(400, { ...data, documentId: randomUUID() });
  await db.teamPlanQuota.upsert({
    where: { teamId },
    create: { teamId, linksUsed: 2, documentsUsed: 2 },
    update: { linksUsed: 2, documentsUsed: 2 },
  });
  const [a, b] = await Promise.all([post(201, data), post(201, data)]);
  assert.equal(a.linkSlug, b.linkSlug);
  const link = await db.link.findUniqueOrThrow({ where: { id: a.linkSlug } });
  assert.equal(a.shareUrl, "/view/" + link.id);
  assert.equal(require("zod").z.string().cuid().parse(a.linkSlug), link.id);
  assert.equal(link.teamId, teamId);
  assert.equal(link.documentId, documentId);
  assert.equal(link.ownerId, userId);
  assert.equal(link.emailProtected, true);
  await post(409, { ...data, documentTitle: "Another" });
  await post(402, { ...data, idempotencyKey: randomUUID() });
  assert.equal(await db.link.count({ where: { teamId } }), 1);
  assert.equal(
    await db.usageMeterEvent.count({ where: { teamId, actorUserId: userId } }),
    2,
  );
  assert.equal((await call("billing/usage", "GET", 200)).usage.links, 3);
});

test("billing webhook signature, parsing and concurrent receipts are enforced on PostgreSQL", async (t) => {
  const { teamId, call } = await fixture(t);
  const webhook = require("@/app/api/v2/billing/webhooks/[provider]/route");
  const send = (provider, status, body, headers) =>
    request(webhook, "POST", status, { provider }, body, headers);
  await send("other", 400, {});
  for (const provider of ["razorpay", "lemon_squeezy", "paddle"])
    await send(provider, 401, {});
  const body = JSON.stringify({
    event_id: randomUUID(),
    event: "subscription.activated",
    payload: {
      subscription: {
        entity: { id: randomUUID(), notes: { teamId, planTier: "PRO" } },
      },
    },
  });
  const signed = (body, status = 200) =>
    send("razorpay", status, body, {
      "x-razorpay-signature": sign("RAZORPAY_WEBHOOK_SECRET", body),
    });
  for (const invalid of ["bad", "{}", "[]", "null"]) await signed(invalid, 400);
  const responses = await Promise.all([signed(body), signed(body)]);
  assert.deepEqual(responses.map((r) => r.data.status).sort(), [
    "duplicate",
    "processed",
  ]);
  assert.equal((await signed(body)).data.deduplicated, true);
  await signed(body.replace(teamId, randomUUID()), 409);
  const summary = await call("billing/usage", "GET", 200);
  assert.equal(summary.planTier, "PRO");
  assert.equal(summary.version, 2);
});

test("portal updates use one version winner and DNS proof must come from the resolver", async (t) => {
  const { call, teamId } = await fixture(t);
  const portal = "agency-portal",
    ws = portal + "/workspaces";
  for (const [route, method] of [
    [portal, "PUT"],
    [ws, "POST"],
  ])
    for (const invalid of ["bad", null, [], {}])
      await call(route, method, 400, invalid);
  assert.equal((await call(portal, "GET", 200)).config, null);
  const cfg = {
    agencyName: "Agency",
    customDomain: "client-" + teamId + ".com",
    hidePoweredBy: true,
    primaryColor: "#111111",
    customSenderDomain: "mail.example.com",
    logoUrl: "https://example.com/logo",
  };
  const { config } = await call(portal, "PUT", 200, cfg);
  await call(portal, "PUT", 400, {
    action: "verify-domain",
    dnsRecords: [config.verificationToken],
  });
  assert.equal((await call(portal, "GET", 200)).config.domainVerified, false);
  const lookup = t.mock.method(
    require("node:dns/promises"),
    "resolveTxt",
    async (name) => {
      assert.equal(name, cfg.customDomain);
      return [
        [
          config.verificationToken.slice(0, 14),
          config.verificationToken.slice(14),
        ],
      ];
    },
  );
  const verify = await call(portal, "PUT", 200, { action: "verify-domain" });
  assert.equal(verify.config.domainVerified, true);
  lookup.mock.mockImplementation(async () => {
    throw Object.assign(new Error("No records"), { code: "ENODATA" });
  });
  await call(portal, "PUT", 422, { action: "verify-domain" });
  lookup.mock.mockImplementation(async () => {
    throw new Error("DNS unavailable");
  });
  await call(portal, "PUT", 503, { action: "verify-domain" });
  const cleared = {
    agencyName: "Second",
    customDomain: null,
    customSenderDomain: null,
    logoUrl: null,
    expectedVersion: verify.config.version,
  };
  const saved = await call(portal, "PUT", 200, cleared);
  assert.equal(saved.config.domainVerified, false);
  await call(portal, "PUT", 409, cleared);
  await call(portal, "PUT", 400, { action: "verify-domain" });
  const workspace = {
    slug: "tenant",
    clientName: "Test",
    brandColor: "#fff",
    customLogoUrl: "https://example.org/image.png",
    active: false,
  };
  await call(ws, "POST", 201, workspace);
  await call(ws, "POST", 409, workspace);
  await call(ws, "POST", 201, {
    ...workspace,
    slug: "other",
    brandColor: null,
    customLogoUrl: null,
  });
  const list = (await call(ws, "GET", 200)).workspaces;
  assert.equal(list.length, 2);
  assert.equal(list[0].agencyTeamId, teamId);
  assert.equal(list[0].active, false);
});

test("CRM connections and subscriptions persist encrypted secrets, redact output and honor revocation", async (t) => {
  const { call, teamId } = await fixture(t);
  const conn = "crm-sync/connections",
    hooks = "crm-sync/webhooks";
  const secret = randomUUID();
  const input = {
    provider: "HUBSPOT",
    accessToken: secret,
    refreshToken: randomUUID(),
    scopes: ["crm.objects.deals.write"],
  };
  const connected = await call(conn, "POST", 201, input);
  assert.equal(JSON.stringify(connected).includes(secret), false);
  assert.equal((await call(conn, "GET", 200)).connections.length, 1);
  const row = await db.crmConnection.findFirstOrThrow({ where: { teamId } });
  assert.notEqual(row.encryptedAccessToken, secret);
  assert.equal(
    require("@/lib/crm-sync/crypto").decryptSecret(row.encryptedAccessToken),
    secret,
  );
  await call(hooks, "POST", 400, {
    targetUrl: "http://localhost",
    signingSecret: secret,
    events: ["document.viewed"],
  });
  await call(hooks, "POST", 201, {
    targetUrl: "https://hooks.example.com/events",
    signingSecret: secret,
    events: ["document.viewed"],
  });
  const list = await call(hooks, "GET", 200);
  assert.equal(list.webhooks.length, 1);
  assert.equal(JSON.stringify(list).includes(secret), false);
  assert.equal(
    (await call(conn, "DELETE", 200, { provider: "HUBSPOT" })).connection
      .status,
    "REVOKED",
  );
});

test("buyer session ownership and signed provider transitions persist one event per stage", async (t) => {
  const { teamId, call } = await fixture(t);
  const slug = randomUUID();
  const pkg = {
    id: "starter",
    name: "Starter",
    description: "Pilot",
    deliverables: ["Report"],
    priceCents: 1000,
    depositPercent: 25,
  };
  const room = { slug, title: "Deal", packages: [pkg], currency: "usd" };
  const create = (data, status = 400) =>
    call("deal-rooms", "POST", status, data);
  for (const invalid of [
    null,
    {},
    { ...room, slug: "!" },
    { ...room, title: "" },
    { ...room, packages: [] },
    { ...room, packages: [null] },
    { ...room, packages: [pkg, pkg] },
    { ...room, packages: [{ ...pkg, priceCents: -10 }] },
    { ...room, packages: [{ ...pkg, depositPercent: 0 }] },
  ])
    await create(invalid);
  await create(room, 201);
  await create(room, 409);
  assert.equal((await call("deal-rooms", "GET", 200)).dealRooms[0].slug, slug);
  const route = require("@/app/api/v2/deal-rooms/[slug]/advance/route");
  const advance = async (body, status = 200, headers = {}) =>
    (await request(route, "POST", status, { slug }, body, headers)).data;
  for (const bad of [
    null,
    [],
    {},
    "bad",
    { action: "VIEW", buyerEmail: "bad" },
  ])
    await advance(bad, 400);
  const viewer = {
    action: "VIEW",
    buyerName: "Buyer",
    buyerEmail: "test@example.invalid",
  };
  const { buyerToken, session } = await advance(viewer);
  assert.equal(session.stage, "VIEWED");
  await advance(viewer, 409);
  const select = {
    targetStage: "SELECTED",
    packageId: pkg.id,
    idempotencyKey: "select",
  };
  await advance(select, 401);
  await advance({ ...select, buyerToken, expectedVersion: 10 }, 409);
  await advance({ ...select, buyerToken, packageId: "invalid" }, 400);
  const chosen = await advance(select, 200, {
    authorization: "Bearer " + buyerToken,
  });
  assert.equal(chosen.session.quotedAmountCents, 250);
  assert.equal(
    (await advance({ ...select, buyerToken })).idempotentReplay,
    true,
  );
  await advance({ ...select, buyerToken, packageId: "different" }, 409);
  const confirm = (body, status = 200, age = 0) => {
    const ts = String(Math.floor(Date.now() / 1000) - age);
    return advance(body, status, {
      "x-docusend-timestamp": ts,
      "x-docusend-signature": sign(
        "DEAL_ROOM_CALLBACK_SECRET",
        ts + "." + slug + "." + JSON.stringify(body),
      ),
    });
  };
  const signed = {
    buyerToken,
    targetStage: "SIGNED",
    signatureEnvelopeId: "signature",
    idempotencyKey: "signed",
  };
  await advance(signed, 403);
  await confirm(signed, 403, 800);
  await confirm({ ...signed, signatureEnvelopeId: null }, 400);
  assert.equal((await confirm(signed)).session.stage, "SIGNED");
  const paid = {
    buyerToken,
    targetStage: "PAID",
    paymentIntentId: "pi",
    paidAmountCents: 250,
    idempotencyKey: "paid",
  };
  await confirm({ ...paid, paidAmountCents: 251 }, 400);
  await confirm({ ...paid, paymentIntentId: null }, 400);
  assert.equal((await confirm(paid)).session.stage, "PAID");
  const booked = {
    buyerToken,
    targetStage: "BOOKED",
    bookingId: "appointment",
    idempotencyKey: "booked",
  };
  await confirm({ ...booked, bookingId: null }, 400);
  assert.equal((await confirm(booked)).session.stage, "BOOKED");
  assert.equal(
    await db.dealRoomStageEvent.count({
      where: { sessionId: session.id, teamId },
    }),
    5,
  );
});

test("only a verified payment and browser receipt together unlock a checkout until refund", async (t) => {
  const { teamId, headers } = await fixture(t);
  const { id: documentId } = await db.document.create({
    data: { teamId, file: "deck.pdf", name: "Deck", type: "pdf" },
  });
  const { id: linkId } = await db.link.create({
    data: { teamId, documentId, allowList: [], denyList: [] },
  });
  const links = require("@/app/api/v2/paywall/links/[linkId]/route");
  const checkout = require("@/app/api/v2/paywall/checkout/route");
  const webhooks = require("@/app/api/v2/paywall/webhooks/[provider]/route");
  const config = (method, status, body) =>
    request(links, method, status, { linkId }, body, headers);
  const access = async (cookie = "") =>
    (
      await request(
        checkout,
        "GET",
        200,
        {},
        undefined,
        { cookie },
        "?linkId=" + linkId,
      )
    ).data.data;
  await config("PUT", 400, { priceCents: 10 });
  await config("PUT", 400, { priceCents: 1000 });
  await config("PUT", 200, {
    priceCents: 1000,
    stripeConnectAccountId: "acct_1234",
  });
  assert.equal((await config("GET", 200)).data.data.config.enabled, true);
  assert.equal((await access()).hasAccess, false);
  const identity = { linkId, buyerEmail: "buyer@example.invalid" };
  const url = "http://localhost:3000/view/" + linkId;
  const start = (data, status) => request(checkout, "POST", status, {}, data);
  await start(
    { ...identity, successUrl: "https://example.com", cancelUrl: url },
    400,
  );
  await start({ ...identity, gumroadLicenseKey: "bad-key" }, 400);
  await start(identity, 400);
  const checkoutId = randomUUID();
  const intent = randomUUID();
  let failure = true;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.stripe.com/v1/checkout/sessions");
    const params = new URLSearchParams(options.body);
    assert.equal(params.get("metadata[linkId]"), linkId);
    assert.equal(
      params.get("payment_intent_data[application_fee_amount]"),
      "30",
    );
    if (failure) return new Response(null, { status: 503 });
    return Response.json({
      id: checkoutId,
      url: "https://checkout.stripe.com/start",
    });
  });
  const input = { ...identity, successUrl: url, cancelUrl: url };
  await start(input, 502);
  assert.equal(await db.paywallPurchase.count({ where: { linkId } }), 0);
  failure = false;
  const pending = await start(input, 200);
  const cookie = pending.headers.get("set-cookie").split(";")[0];
  assert.equal((await access(cookie)).hasAccess, false);
  assert.equal((await access(cookie + "corrupt")).hasAccess, false);
  const ids = [];
  t.after(() =>
    db.paywallWebhookEvent.deleteMany({
      where: { externalEventId: { in: ids } },
    }),
  );
  const event = (type, object) => {
    const id = randomUUID();
    ids.push(id);
    return JSON.stringify({ id, type, data: { object } });
  };
  const send = async (body, status = 200) => {
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = sign("STRIPE_PAYWALL_WEBHOOK_SECRET", ts + "." + body);
    return (
      await request(webhooks, "POST", status, { provider: "stripe" }, body, {
        "stripe-signature": "t=" + ts + ",v1=" + signature,
      })
    ).data.data;
  };
  const success = "checkout.session.completed";
  const paid = {
    id: checkoutId,
    payment_intent: intent,
    amount_total: 1000,
    currency: "usd",
    payment_status: "paid",
  };
  await send("bad", 400);
  await send("{}", 400);
  await send(event(success, { ...paid, payment_status: "unpaid" }), 400);
  await send(event(success, { ...paid, amount_total: 1 }), 400);
  await send(event(success, { ...paid, currency: "eur" }), 400);
  assert.equal((await access(cookie)).hasAccess, false);
  const payload = event(success, paid);
  assert.equal((await send(payload)).action, "PURCHASE_MARKED_PAID");
  assert.equal((await send(payload)).duplicate, true);
  await send(payload.replace("paid", "unpaid"), 409);
  const { canViewPaidDocument } = require("@/lib/paywall/paywall-service");
  assert.equal(await canViewPaidDocument(linkId, cookie), true);
  assert.equal((await access(cookie)).hasAccess, true);
  await start(identity, 400);
  const refund = event("charge.refunded", { payment_intent: intent });
  assert.equal((await send(refund)).action, "ENTITLEMENT_REFUNDED");
  assert.equal(await canViewPaidDocument(linkId, cookie), false);
  assert.equal((await access(cookie)).hasAccess, false);
  assert.equal(
    (await send(event(success, paid))).action,
    "OUT_OF_ORDER_REFUND_PRESERVED",
  );
  assert.equal((await config("DELETE", 200)).data.data.enabled, false);
  assert.equal((await access()).requiresPayment, false);
  await start(identity, 404);
});

test("a stored view cannot mint fresh page URLs once payment is enabled", async (t) => {
  const { teamId, userId } = await fixture(t);
  const doc = await db.document.create({
    data: {
      teamId,
      ownerId: userId,
      name: "Preview",
      file: "deck.pdf",
      type: "pdf",
      versions: {
        create: { file: "deck.pdf", isPrimary: true, versionNumber: 1 },
      },
    },
    include: { versions: true },
  });
  const { id: linkId } = await db.link.create({
    data: { teamId, documentId: doc.id, allowList: [], denyList: [] },
  });
  const { id: viewId } = await db.view.create({
    data: { linkId, documentId: doc.id },
  });
  await db.paywallConfig.create({
    data: { teamId, linkId, enabled: true, priceCents: 200 },
  });
  // Only external identity, rate and storage services are simulated.
  for (const [path, exports] of Object.entries({
    "@/lib/auth/auth-options": { authOptions: {} },
    "@/lib/auth/dataroom-auth": {},
    "@/lib/auth/preview-auth": {},
    "@/lib/auth/link-session": {},
    "@/lib/redis": {
      ratelimit: () => ({ limit: async () => ({ success: true }) }),
    },
    "@/lib/files/get-file": {
      getFile: () => assert.fail("unpaid storage request"),
    },
    "@/lib/files/sign-page-links": {
      signPageLinks: () => assert.fail("unpaid signed URLs"),
    },
  })) {
    const id = require.resolve(path);
    const previous = require.cache[id];
    require.cache[id] = { id, loaded: true, exports };
    t.after(() => {
      if (previous) require.cache[id] = previous;
      else delete require.cache[id];
    });
  }
  const { POST } = require("@/app/api/views/pages/route");
  const response = await POST(
    new Request("http://localhost:3000/api/views/pages", {
      method: "POST",
      body: JSON.stringify({
        viewId,
        documentVersionId: doc.versions[0].id,
        pageNumbers: [1],
      }),
    }),
  );
  assert.equal(response.status, 402);
  assert.deepEqual(await response.json(), { message: "Payment required." });
});
