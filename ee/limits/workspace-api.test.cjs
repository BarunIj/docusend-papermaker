const assert = require("node:assert/strict");
const test = require("node:test");
const { randomUUID } = require("node:crypto");
const { PrismaClient } = require("@prisma/client");
const { checkDatabase } = require("../../.github/scripts/policy.mjs");

checkDatabase(
  process.env.POSTGRES_PRISMA_URL,
  process.env.POSTGRES_PRISMA_URL_NON_POOLING,
);
const db = new PrismaClient();
globalThis.prisma = db;
let session;
function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports };
}
const auth = { getServerSession: async () => session };
stub("next-auth", auth);
stub("next-auth/next", auth);
stub("@/lib/auth/auth-options", { authOptions: {} });
stub("@/lib/featureFlags", { getFeatureFlags: async () => ({}) });
const limits = require("./handler").default;
test.after(() => db.$disconnect());

async function call(
  handler,
  teamId,
  method = "GET",
  body,
  contentType = "application/json",
) {
  const res = {
    headers: {},
    status(code) {
      this.code = code;
      return this;
    },
    json(value) {
      this.value = JSON.parse(JSON.stringify(value));
      return this;
    },
    end(value) {
      this.value = value;
      return this;
    },
    setHeader(key, value) {
      this.headers[key] = value;
    },
  };
  await handler(
    {
      method,
      query: { teamId },
      headers: { "content-type": contentType },
      body,
    },
    res,
  );
  return res;
}
async function fixture(t, settings = {}) {
  const user = await db.user.create({ data: { name: "Workspace owner" } });
  const { id: teamId } = await db.team.create({
    data: {
      name: "Example",
      users: { create: { userId: user.id, role: "ADMIN" } },
      ...settings,
    },
  });
  session = { user };
  t.after(async () => {
    await db.team.delete({ where: { id: teamId } });
    await db.user.delete({ where: { id: user.id } });
    session = null;
  });
  return { teamId, user };
}

test("a partial Pro override keeps the 300 document limit in the HTTP response", async (t) => {
  const { teamId, user } = await fixture(t, {
    plan: "pro",
    limits: { users: 2 },
  });
  const result = await call(limits, teamId);
  assert.equal(result.code, 200);
  assert.equal(result.value.documents, 300);
  assert.equal(result.value.links, null);
  assert.equal(result.value.users, 2);
  assert.equal(result.headers["Cache-Control"], "private, no-store");
  assert.deepEqual(result.value.usage, {
    documents: 0,
    links: 0,
    domains: 0,
    datarooms: 0,
    users: 1,
  });
  assert.equal((await call(limits, randomUUID())).code, 403);
  await db.userTeam.update({
    where: { userId_teamId: { userId: user.id, teamId } },
    data: { blockedAt: new Date() },
  });
  assert.equal((await call(limits, teamId)).code, 403);
  session = null;
  assert.equal((await call(limits, teamId)).code, 401);
});
test("only active admins can start a hosted checkout, retry an outage and manage their subscription", async (t) => {
  const handler =
    require("@/pages/api/teams/[teamId]/billing/razorpay").default;
  const { teamId, user } = await fixture(t);
  const where = { userId_teamId: { teamId, userId: user.id } };
  const order = { action: "checkout", tier: "pro" };
  const start = () => call(handler, teamId, "POST", order);
  const config = {
    RAZORPAY_KEY_ID: "fixture-id",
    RAZORPAY_KEY_SECRET: "fixture-key",
    RAZORPAY_WEBHOOK_SECRET: "fixture-hook",
    RAZORPAY_PRO_PLAN_ID: "plan_pro",
    RAZORPAY_AGENCY_PLAN_ID: "plan_agency",
  };
  const previous = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(config)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  Object.assign(process.env, config);
  let attempts = 0;
  const item = {
    id: "sub_" + randomUUID().replaceAll("-", ""),
    plan_id: "plan_pro",
    short_url: "https://rzp.io/rzp/pro",
    status: "created",
    paid_count: 0,
    current_start: null,
    current_end: null,
  };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    attempts++;
    const endpoint = "https://api.razorpay.com/v1/subscriptions";
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    if (url === endpoint) {
      assert.equal(init.method, "POST");
      const payload = JSON.parse(init.body);
      assert.equal(payload.plan_id, config.RAZORPAY_PRO_PLAN_ID);
      assert.deepEqual(payload.notes, { teamId });
      assert.ok(payload.expire_by > Date.now() / 1000);
      if (attempts === 1)
        return new Response("private outage details", { status: 503 });
      if (attempts === 2)
        return Response.json({
          ...item,
          short_url: "https://rzp.io.example.org/redirect",
        });
    } else if (url.endsWith("/cancel")) {
      assert.equal(url, endpoint + "/" + item.id + "/cancel");
      assert.deepEqual(JSON.parse(init.body), { cancel_at_cycle_end: false });
      item.status = "cancelled";
    } else {
      assert.equal(url, endpoint + "/" + item.id);
      assert.equal(init.method, "GET");
    }
    return Response.json(item);
  });
  session = null;
  assert.equal((await start()).code, 401);
  session = { user };
  assert.equal((await call(handler, randomUUID(), "POST", order)).code, 401);
  for (const member of [
    { role: "MEMBER" },
    { role: "ADMIN", blockedAt: new Date() },
  ]) {
    await db.userTeam.update({ where, data: member });
    assert.equal((await start()).code, 403);
  }
  await db.userTeam.update({ where, data: { blockedAt: null } });
  const get = await call(handler, teamId);
  assert.equal(get.code, 405);
  assert.equal(get.headers.Allow, "POST");
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
  assert.equal((await start()).code, 503);
  Object.assign(process.env, config);
  for (const input of [
    { ...order, plan_id: "plan_other" },
    { action: "checkout", tier: "free" },
    { action: "cancel", teamId },
    {},
  ]) {
    assert.equal((await call(handler, teamId, "POST", input)).code, 400);
  }
  assert.equal(
    (await call(handler, teamId, "POST", order, "text/plain")).code,
    400,
  );
  assert.equal(attempts, 0);
  const failed = await start();
  assert.equal(failed.code, 502);
  assert.doesNotMatch(
    JSON.stringify(failed.value),
    /private outage|fixture-key/,
  );
  assert.equal((await start()).code, 502);
  assert.equal(await db.razorpaySubscription.count({ where: { teamId } }), 0);
  const created = await start();
  assert.equal(created.code, 200);
  assert.deepEqual(created.value, { url: item.short_url });
  assert.equal(created.headers["Cache-Control"], "private, no-store");
  assert.equal(
    (await call(handler, teamId, "POST", { ...order, tier: "agency" })).code,
    409,
  );
  assert.equal(
    (await call(handler, teamId, "POST", { action: "refresh" })).code,
    200,
  );
  assert.equal(
    (await call(handler, teamId, "POST", { action: "cancel" })).code,
    200,
  );
  assert.equal(attempts, 5);
  assert.equal(
    (await db.razorpaySubscription.findUniqueOrThrow({ where: { teamId } }))
      .status,
    "cancelled",
  );
  assert.equal(
    (await db.team.findUniqueOrThrow({ where: { id: teamId } })).plan,
    "free",
  );
});
