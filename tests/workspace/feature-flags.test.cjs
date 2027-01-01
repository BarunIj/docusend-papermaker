const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { fixture } = require("./fixtures.cjs");
const api = require("../../app/api/v2/docusend_papermaker/feature-flags/route");
const alias = require("../../app/api/v2/docusend_papermaker/r16-feature-flags-controlled-rollout-sdk/route");
async function call(request, status, route = api) {
  const res = await route[request.method](request);
  const value = await res.json();
  assert.equal(res.status, status, JSON.stringify(value.error || {}));
  assert.match(res.headers.get("cache-control"), /no-store/);
  return value;
}
test("both registered routes enforce tenant scope, role and live membership", async (t) => {
  const f = await fixture(t),
    other = await fixture(t);
  await call(f.req(undefined, undefined, other.token), 403, alias);
  await call(f.req({}, undefined, (await f.person("MEMBER")).token), 403);
  await call(
    f.req({}, undefined, f.token, "POST", "", { "x-actor-id": "guess" }),
    403,
  );
  await f.db.userTeam.update({
    where: { userId_teamId: { userId: f.userId, teamId: f.teamId } },
    data: { blockedAt: new Date() },
  });
  await call(f.req(), 403);
  assert.equal(
    await f.db.workspaceReceipt.count({ where: { teamId: f.teamId } }),
    0,
  );
});

const { bucket, evaluate } = require("../../lib/feature-flags/operations");
const { performance } = require("node:perf_hooks");
const value = {
  flagKey: "beta",
  group: "viewer",
  offset: 0,
  rolloutPct: 60,
  enabled: true,
  expectedVersion: 0,
};
test("Murmur3 reference buckets and local signed evaluation", async (t) => {
  process.env.FEATURE_FLAGS_SIGNING_SECRET = randomUUID();
  assert.equal(bucket("foo"), 84);
  assert.equal(bucket("hello"), 51);
  const f = await fixture(t);
  const id = randomUUID();
  const both = await Promise.all([
    api.POST(f.req(value, id)),
    alias.POST(f.req(value, id)),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 201]);
  await call(f.req({ ...value, rolloutPct: 30 }, id), 409);
  await call(f.req({ ...value, flagKey: "other", offset: 20 }), 409);
  await call(
    f.req({ ...value, flagKey: "other", offset: 60, rolloutPct: 41 }),
    400,
  );
  await call(
    f.req({ ...value, flagKey: "other", offset: 60, rolloutPct: 40 }),
    201,
  );
  const current = await call(f.req(), 200);
  assert.equal(current.rules.filter((r) => r.treatment).length, 1);
  const row = await f.db.experimentAssignment.findFirstOrThrow({
    where: { teamId: f.teamId, flagKey: "beta" },
  });
  const start = performance.now();
  for (let i = 0; i < 1000; i++)
    evaluate(row, f.userId, process.env.FEATURE_FLAGS_SIGNING_SECRET);
  const duration = (performance.now() - start) / 1000;
  t.diagnostic("Mean local evaluation " + duration + " ms");
  assert.ok(duration < 2);
  const { token } = await f.person("MEMBER");
  await call(f.req(undefined, undefined, token), 403);
  const sdk = () =>
    call(
      f.req(undefined, undefined, token, "GET", "&flagKey=beta"),
      200,
      alias,
    );
  assert.deepEqual(await sdk(), await sdk());
  await call(
    f.req(
      { ...value, expectedVersion: 1, rolloutPct: 30 },
      undefined,
      f.token,
      "PATCH",
    ),
    200,
  );
  await call(
    f.req({ ...value, expectedVersion: 1 }, undefined, f.token, "PATCH"),
    409,
  );
  await call(
    f.req({ ...value, expectedVersion: 2 }, undefined, f.token, "DELETE"),
    200,
  );
  assert.equal((await sdk()).treatment, false);
  assert.equal(
    (
      await call(
        f.req(undefined, undefined, token, "GET", "&flagKey=unknown"),
        200,
      )
    ).treatment,
    false,
  );
  assert.equal(
    await f.db.experimentAssignment.count({ where: { teamId: f.teamId } }),
    4,
  );
  await f.db.experimentAssignment.updateMany({
    where: { teamId: f.teamId },
    data: { rolloutPct: 12 },
  });
  assert.equal((await call(f.req(), 409)).fallback, undefined);
  const invalid = await alias.GET(
    f.req(undefined, undefined, token, "GET", "&flagKey=beta"),
  );
  assert.equal(invalid.status, 409);
  assert.equal(invalid.headers.get("retry-after"), null);
  const denied = await invalid.json();
  assert.equal(denied.error.code, "INVALID_RULE_SIGNATURE");
  assert.equal(denied.error.retryable, false);
  assert.equal(denied.error.degraded_fallback_used, true);
  assert.deepEqual(denied.fallback, { treatment: false });
  assert.equal(
    await f.db.experimentAssignment.count({ where: { teamId: f.teamId } }),
    4,
  );
  delete process.env.FEATURE_FLAGS_SIGNING_SECRET;
  await call(f.req(), 503);
});

test("SDK uses version 1 and returns control during a service cooldown without changing rules", async (t) => {
  const f = await fixture(t);
  const { db, teamId } = f;
  process.env.FEATURE_FLAGS_SIGNING_SECRET = randomUUID();
  t.after(() => {
    delete process.env.FEATURE_FLAGS_SIGNING_SECRET;
  });
  const read = (version = 1) =>
    f.req(
      undefined,
      undefined,
      f.token,
      "GET",
      "&flagKey=beta&schemaVersion=" + version,
    );
  const bad = await call(read(2), 400, alias);
  assert.equal(bad.error.code, "SCHEMA_VERSION");
  await call(f.req({ ...value, schemaVersion: 1, rolloutPct: 100 }), 201);
  assert.equal((await call(read(), 200)).treatment, true);
  const where = { teamId, feature: "feature-flags" };
  await db.workspaceWindow.updateMany({
    where,
    data: { resumeAt: new Date(Date.now() + 60000) },
  });
  const result = await call(read(), 503, alias);
  assert.equal(result.error.code, "SERVICE_COOLDOWN");
  assert.equal(result.error.degraded_fallback_used, true);
  assert.deepEqual(result.fallback, { treatment: false });
  assert.equal(
    (await call(f.req({ ...value, flagKey: "other" }), 503)).fallback,
    undefined,
  );
  assert.equal(await db.workspaceReceipt.count({ where }), 1);
  await db.workspaceWindow.updateMany({
    where,
    data: { resumeAt: new Date(1) },
  });
  assert.equal((await call(read(), 200, alias)).treatment, true);
});
