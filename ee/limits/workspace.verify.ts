import { POST } from "@/app/api/webhooks/razorpay/route";
import {
  checkout,
  syncSubscription,
  verifySignature,
} from "@/ee/features/billing/razorpay/subscriptions";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";

import prisma from "@/lib/prisma";

import { getLimits, resolvePlanLimits } from "./server";
import {
  type Resource,
  capacityError,
  hasCapacity,
  resourceNames,
} from "./usage";

test("partial overrides inherit caps, null is unlimited and zero denies creation", () => {
  assert.equal(resolvePlanLimits("pro", { users: 2 }).documents, 300);
  assert.equal(resolvePlanLimits("pro+old", {}).links, Infinity);
  assert.equal(resolvePlanLimits("agency", null).datarooms, 100);
  assert.equal(resolvePlanLimits("free+drtrial", null).datarooms, 1);
  assert.equal(resolvePlanLimits("free", { links: 0 }).links, 0);
  assert.equal(resolvePlanLimits("free", { links: null }).links, Infinity);
  assert.equal(hasCapacity(0, 0), false);
  assert.equal(hasCapacity(50, 50), false);
  assert.equal(hasCapacity(100, null), true);
  assert.equal(capacityError(new Error("Other error")), null);
});

const secret = "test-webhook-secret";
const signature = (body: string) =>
  createHmac("sha256", secret).update(body).digest("hex");
test("signatures are over the exact body and reject malformed digests", async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = secret;
  const body = '{"event":"subscription.charged"}';
  assert.equal(verifySignature(Buffer.from(body), signature(body)), true);
  assert.equal(
    verifySignature(Buffer.from(body + " "), signature(body)),
    false,
  );
  assert.equal(verifySignature(Buffer.from(body), null), false);
  const response = await POST(
    new Request("http://localhost/api/webhooks/razorpay", {
      method: "POST",
      body,
      headers: { "x-razorpay-signature": "xyz" },
    }),
  );
  assert.equal(response.status, 401);
});

const { checkDatabase } = require("../../.github/scripts/policy.mjs");
checkDatabase(
  process.env.POSTGRES_PRISMA_URL,
  process.env.POSTGRES_PRISMA_URL_NON_POOLING,
);
test.after(async () => {
  await prisma.$disconnect();
});

test("database caps agree with the API across tiers and trials", async () => {
  for (const plan of [
    "free",
    "pro",
    "agency",
    "business+old",
    "free+drtrial",
    "pro+drtrial",
    "datarooms",
    "datarooms-plus",
    "datarooms-premium",
    "datarooms-unlimited",
  ]) {
    for (const custom of [
      {},
      { documents: 2, links: 0, users: 7, domains: null },
    ]) {
      const limits = resolvePlanLimits(plan, custom);
      const rows = await prisma.$queryRaw<
        Array<{ resource: Resource; cap: bigint | null }>
      >`
        SELECT r AS resource, workspace_capacity(${plan},${JSON.stringify(custom)}::jsonb,r) AS cap
        FROM unnest(${Object.keys(resourceNames)}::text[]) r`;
      assert.equal(rows.length, 5);
      for (const { resource, cap } of rows)
        assert.equal(
          cap === null ? Infinity : Number(cap),
          limits[resource],
          plan + " " + resource,
        );
    }
  }
});

test("the webhook rejects malformed events and ignores unrelated or unknown subscriptions", async (t) => {
  process.env.RAZORPAY_WEBHOOK_SECRET = secret;
  const send = (body: string) =>
    POST(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        body,
        headers: { "x-razorpay-signature": signature(body) },
      }),
    );
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 503 }),
  );
  assert.equal((await send("{")).status, 400);
  assert.equal((await send('{"event":"charge.created"}')).status, 204);
  assert.equal((await send('{"event":"subscription.activated"}')).status, 400);
  assert.equal(
    (
      await send(
        JSON.stringify({
          event: "subscription.activated",
          payload: { subscription: { entity: { id: "sub_unknown" } } },
        }),
      )
    ).status,
    204,
  );
  assert.equal(fetch.mock.callCount(), 0);
});

const rejectsLimit = (key: Resource) => (error: unknown) =>
  capacityError(error)?.resource === key;

test("concurrent inserts, nested links, transfers, restores, and seat reservations cannot cross limits", async () => {
  const team = await prisma.team.create({
    data: {
      name: "capacity test",
      limits: { documents: 1, links: 0, users: 2 },
    },
  });
  const other = await prisma.team.create({
    data: { name: "transfer source" },
  });
  const teamId = team.id;
  const user = await prisma.user.create({
    data: { email: randomUUID() + "@example.org" },
  });
  const guest = await prisma.user.create({
    data: { email: randomUUID() + "@example.org" },
  });
  try {
    await prisma.userTeam.create({
      data: { userId: user.id, teamId, role: "ADMIN" },
    });
    const create = () =>
      prisma.document.create({
        data: { teamId, name: "Test", file: "file" },
      });
    await assert.rejects(
      prisma.document.create({
        data: {
          teamId,
          name: "Nested",
          file: "file",
          links: { create: { teamId } },
        },
      }),
      rejectsLimit("links"),
    );
    assert.equal(await prisma.document.count({ where: { teamId } }), 0);
    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, create),
    );
    assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 1);
    for (const a of attempts)
      if (a.status === "rejected")
        assert.equal(capacityError(a.reason)?.resource, "documents");
    const moved = await prisma.document.create({
      data: { teamId: other.id, name: "Move", file: "file" },
    });
    await assert.rejects(
      prisma.document.update({ where: { id: moved.id }, data: { teamId } }),
      rejectsLimit("documents"),
    );
    await assert.rejects(
      prisma.domain.create({
        data: { teamId, slug: randomUUID() + ".example.org" },
      }),
      rejectsLimit("domains"),
    );
    await assert.rejects(
      prisma.dataroom.create({
        data: { teamId, name: "Room", pId: randomUUID() },
      }),
      rejectsLimit("datarooms"),
    );

    await prisma.team.update({
      where: { id: teamId },
      data: { limits: { links: 1, users: 2 } },
    });
    const link = await prisma.link.create({ data: { teamId } });
    await prisma.link.update({
      where: { id: link.id },
      data: { deletedAt: new Date() },
    });
    await prisma.link.create({ data: { teamId } });
    await assert.rejects(
      prisma.link.update({
        where: { id: link.id },
        data: { deletedAt: null },
      }),
      rejectsLimit("links"),
    );

    const invite = (email: string) =>
      prisma.invitation.create({
        data: {
          teamId,
          email,
          expires: new Date(Date.now() + 60000),
          token: randomUUID(),
        },
      });
    await invite(guest.email!);
    await assert.rejects(
      invite(randomUUID() + "@example.org"),
      rejectsLimit("users"),
    );
    const { usage } = await getLimits({ teamId, userId: user.id });
    assert.deepEqual(usage, {
      documents: 1,
      links: 1,
      datarooms: 0,
      domains: 0,
      users: 2,
    });
    await prisma.$transaction([
      prisma.userTeam.create({ data: { teamId, userId: guest.id } }),
      prisma.invitation.deleteMany({ where: { teamId } }),
    ]);
    await assert.rejects(
      getLimits({ teamId: other.id, userId: user.id }),
      /Team not found/,
    );
  } finally {
    await prisma.team.deleteMany({
      where: { id: { in: [teamId, other.id] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: [user.id, guest.id] } },
    });
  }
});

test("Razorpay resumes a single checkout and only grants a verified paid plan", async (t) => {
  Object.assign(process.env, {
    RAZORPAY_KEY_ID: "test",
    RAZORPAY_KEY_SECRET: "secret",
    RAZORPAY_WEBHOOK_SECRET: secret,
    RAZORPAY_PRO_PLAN_ID: "plan_pro",
    RAZORPAY_AGENCY_PLAN_ID: "plan_agency",
  });
  const { handleBillingWebhook } =
    await import("@/app/api/v2/billing/webhooks/[provider]/handlers");
  const secondary = await handleBillingWebhook(
    new Request("http://localhost/api/v2/billing/webhooks/razorpay", {
      method: "POST",
      body: "{}",
    }),
    "razorpay",
  );
  assert.equal(secondary.status, 409);
  assert.equal((await secondary.json()).error.code, "USE_WORKSPACE_RECEIVER");
  const { id: teamId } = await prisma.team.create({
    data: { name: "billing test" },
  });
  const current = () =>
    prisma.team.findUniqueOrThrow({ where: { id: teamId } });
  const now = Math.floor(Date.now() / 1000);
  const state = {
    id: "sub_" + randomUUID().replaceAll("-", ""),
    plan_id: "plan_agency",
    status: "created",
    paid_count: 0,
    current_start: now,
    current_end: now + 86400,
    short_url: "https://rzp.io/rzp/test",
  };
  let creates = 0;
  let refunded = 25;
  const originalEnd = state.current_end;
  const refund = () => {
    const body = JSON.stringify({
      event: "refund.processed",
      payload: { refund: { entity: { payment_id: "pay_test" } } },
    });
    return POST(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        body,
        headers: { "x-razorpay-signature": signature(body) },
      }),
    );
  };
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string, init: RequestInit) => {
      if (input.endsWith("/payments/pay_test"))
        return Response.json({
          id: "pay_test",
          invoice_id: "inv_test",
          amount: 100,
          amount_refunded: refunded,
        });
      if (input.endsWith("/invoices/inv_test"))
        return Response.json({
          id: "inv_test",
          subscription_id: state.id,
          payment_id: "pay_test",
          billing_end: originalEnd,
        });
      if (input.endsWith("/subscriptions")) {
        creates++;
        assert.equal(JSON.parse(String(init.body)).plan_id, "plan_agency");
      } else if (input.endsWith("/cancel")) {
        assert.equal(JSON.parse(String(init.body)).cancel_at_cycle_end, true);
      } else assert.ok(input.endsWith("/" + state.id));
      return Response.json(state);
    },
  );
  const notify = async () => {
    const body = JSON.stringify({
      event: "subscription.charged",
      payload: {
        subscription: {
          entity: { id: state.id, plan_id: "forged", status: "active" },
        },
      },
    });
    return POST(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        body,
        headers: { "x-razorpay-signature": signature(body) },
      }),
    );
  };
  try {
    const urls = await Promise.all([
      checkout(teamId, "agency"),
      checkout(teamId, "agency"),
    ]);
    assert.equal(creates, 1);
    assert.equal(urls[0], state.short_url);
    await assert.rejects(checkout(teamId, "pro"), /already in progress/);
    state.status = "pending";
    assert.equal((await notify()).status, 204);
    assert.equal((await current()).plan, "free");
    state.status = "active";
    assert.equal((await notify()).status, 204);
    assert.equal((await current()).plan, "free");
    state.paid_count = 1;
    state.plan_id = "plan_wrong";
    assert.equal((await notify()).status, 503);
    assert.equal((await current()).plan, "free");
    state.plan_id = "plan_agency";
    const metering = () =>
      prisma.teamPlanQuota.findUniqueOrThrow({ where: { teamId } });
    await prisma.teamPlanQuota.create({ data: { teamId, linksUsed: 3 } });
    assert.equal((await notify()).status, 204);
    const upgraded = await metering();
    assert.equal(upgraded.planTier, "AGENCY");
    assert.equal(upgraded.externalSubId, state.id);
    assert.equal(upgraded.linksUsed, 3);
    assert.equal((await notify()).status, 204);
    assert.equal((await current()).plan, "business");
    assert.equal((await metering()).version, upgraded.version);
    assert.equal((await refund()).status, 204);
    assert.equal((await current()).plan, "business");
    refunded = 100;
    assert.equal((await refund()).status, 204);
    assert.equal((await metering()).planTier, "FREE");
    assert.equal((await metering()).linksUsed, 3);
    assert.equal((await current()).plan, "free");
    assert.equal((await notify()).status, 204);
    assert.equal((await current()).plan, "free");
    state.current_start = originalEnd;
    state.current_end += 86400;
    state.paid_count = 2;
    assert.equal((await notify()).status, 204);
    assert.equal((await metering()).planTier, "AGENCY");
    assert.equal((await refund()).status, 204);
    assert.equal((await current()).plan, "business");
    await syncSubscription(teamId, undefined, true);
    assert.equal((await current()).plan, "business");
    state.status = "cancelled";
    await notify();
    assert.equal((await current()).plan, "free");
    state.status = "active";
    await notify();
    assert.equal((await current()).plan, "free");
    await prisma.team.update({
      where: { id: teamId },
      data: { subscriptionId: "stripe-" + teamId },
    });
    await assert.rejects(checkout(teamId, "pro"), /existing subscription/);
  } finally {
    await prisma.team.delete({ where: { id: teamId } });
  }
});
