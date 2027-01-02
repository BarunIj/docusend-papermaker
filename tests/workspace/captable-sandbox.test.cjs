const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { fixture } = require("./fixtures.cjs");
const api = require("../../app/api/v2/docusend_papermaker/captable-sandbox/route");
const alias = require("../../app/api/v2/docusend_papermaker/dynamic-cap-table-financial-model-sandbox/route");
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

process.env.CAPTABLE_SANDBOX_SECRET = randomUUID();
const sample = (dataroomId) => ({
  dataroomId,
  name: "Seed",
  asOf: "2026-01-01",
  shares: 1000000,
  preMoneyValuationUsd: 10000000,
  newInvestmentUsd: 2500000,
  optionPoolPct: 10,
  revenueGrowthPct: 50,
  grossMarginPct: 80,
  baseArrUsd: 1000000,
});
const download = (f, id, version, token) =>
  f.req(
    undefined,
    undefined,
    token,
    "GET",
    "&export=totals&id=" + id + "&version=" + version,
  );
test("fixed decimal ties, extreme dilution and growth have reproducible outputs", () => {
  const {
    computeDeterministicScenario: run,
  } = require("../../lib/captable-sandbox");
  const v = sample("room");
  const tie = run({
    ...v,
    baseArrUsd: 1,
    revenueGrowthPct: 0.5,
    grossMarginPct: 50,
  });
  assert.deepEqual(tie.projections[0], {
    year: 1,
    arrUsd: 1.01,
    grossProfitUsd: 0.51,
  });
  for (const i of [50000, 2500000, 1000000000]) {
    for (const p of [500000, 10000000, 5000000000]) {
      const r = run({
        ...v,
        newInvestmentUsd: i,
        preMoneyValuationUsd: p,
        optionPoolPct: 35,
      });
      assert.equal(
        Math.round(
          (r.investorOwnershipPct +
            r.optionPoolDilutionPct +
            r.existingHoldersOwnershipPct) *
            100,
        ),
        10000,
      );
      assert.ok(r.existingHoldersOwnershipPct >= 0);
    }
  }
});
test("private revisions, replay, export totals and archival are tenant and actor bound", async (t) => {
  const f = await fixture(t),
    db = f.db,
    other = await f.person();
  const data = sample((await f.room()).id),
    key = randomUUID();
  const attempts = await Promise.all([
    api.POST(f.req(data, key)),
    alias.POST(f.req(data, key)),
  ]);
  assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 201]);
  const saved = await Promise.all(attempts.map((r) => r.json()));
  const id = saved[0].target;
  assert.equal(saved[1].target, id);
  await call(f.req({ ...data, shares: 2 }, key), 409);
  const current = await call(f.req(), 200);
  assert.equal(current.models[0].pricePerShareUsd, "10.00000000");
  assert.equal(current.models[0].output.existingHoldersOwnershipPct, 72);
  assert.deepEqual(
    (await call(f.req(undefined, undefined, other.token), 200)).models,
    [],
  );
  await call(download(f, id, 1, other.token), 404);
  await call(f.req({ id, version: 1 }, undefined, other.token, "DELETE"), 404);
  const { csv } = await call(download(f, id, 1), 200, alias);
  assert.match(
    csv,
    /Post money USD,12500000.00\r\nInvestor percent,20.00\r\nPool percent,8.00\r\nExisting percent,72.00/,
  );
  assert.ok(csv.endsWith("Gross profit USD year 3,2700000.00\r\n"));
  assert.ok(!csv.includes(data.name) && !csv.includes(id));
  await call(
    f.req(
      undefined,
      undefined,
      f.token,
      "GET",
      "&export=xlsx&id=" + id + "&version=1",
    ),
    400,
  );
  const revise = (values) =>
    f.req({ id, version: 1, values }, undefined, f.token, "PATCH");
  await call(revise({ ...data, dataroomId: (await f.room()).id }), 409);
  const races = await Promise.all([
    api.PATCH(revise({ ...data, shares: 500000 })),
    api.PATCH(revise({ ...data, shares: 100000 })),
  ]);
  assert.deepEqual(races.map((x) => x.status).sort(), [200, 409]);
  await call(download(f, id, 1), 409);
  assert.equal(
    (await call(f.req({ id, version: 2 }, undefined, f.token, "DELETE"), 200))
      .revision,
    3,
  );
  assert.deepEqual((await call(f.req(), 200)).models, []);
  await call(download(f, id, 3), 404);
  assert.equal(
    await db.capTableSandboxUsageEvent.count({ where: { modelId: id } }),
    3,
  );
  const foreign = await fixture(t);
  await assert.rejects(
    db.capTableSandboxUsageEvent.create({
      data: {
        modelId: id,
        teamId: foreign.teamId,
        actorId: foreign.userId,
        idempotencyKey: randomUUID(),
        eventHash: "foreign",
        eventType: "CREATE",
      },
    }),
    { code: "P2003" },
  );
});
test("invalid assumptions and inaccessible rooms produce no side effects, and changed outputs cannot be exported", async (t) => {
  const f = await fixture(t),
    foreign = await fixture(t),
    room = await f.room(),
    data = sample(room.id);
  for (const partial of [
    { shares: 0 },
    { shares: 1.1 },
    { asOf: "2026-02-29" },
    { optionPoolPct: 35.01 },
    { newInvestmentUsd: 50000.001 },
    { allowRawSheetExport: true },
    { baseArrUsd: 0 },
  ]) {
    assert.equal(
      (await call(f.req({ ...data, ...partial }), 400)).error.code,
      "INVALID_INPUT",
    );
  }
  await call(f.req(sample((await foreign.room()).id)), 404);
  const count = () =>
    f.db.capTableSandboxModel.count({ where: { teamId: f.teamId } });
  assert.equal(await count(), 0);
  const { target: id } = await call(f.req(data), 201);
  const freeze = (isFrozen) =>
    f.db.dataroom.update({ where: { id: room.id }, data: { isFrozen } });
  await freeze(true);
  await call(download(f, id, 1), 404);
  await call(f.req(data), 404);
  await freeze(false);
  await f.db.capTableSandboxUsageEvent.updateMany({
    where: { modelId: id },
    data: { eventHash: "0".repeat(64) },
  });
  assert.equal(
    (await call(download(f, id, 1), 409)).error.code,
    "EVENT_MISMATCH",
  );
  await f.db.capTableSandboxModel.update({
    where: { id },
    data: { scenarioOutputJson: { postMoneyValuationUsd: 2 } },
  });
  assert.equal(
    (await call(download(f, id, 1), 409)).error.code,
    "CALCULATION_MISMATCH",
  );
});
test("a missing signature and an event conflict roll back a new model and leave the request retryable", async (t) => {
  const f = await fixture(t),
    teamId = f.teamId,
    key = randomUUID(),
    data = sample((await f.room()).id);
  const count = () => f.db.capTableSandboxModel.count({ where: { teamId } });
  const secret = process.env.CAPTABLE_SANDBOX_SECRET;
  try {
    delete process.env.CAPTABLE_SANDBOX_SECRET;
    await call(f.req(data, key), 503);
  } finally {
    process.env.CAPTABLE_SANDBOX_SECRET = secret;
  }
  assert.equal(await count(), 0);
  const event = await f.db.capTableSandboxUsageEvent.create({
    data: {
      teamId,
      idempotencyKey: key,
      actorId: f.userId,
      eventType: "legacy",
      eventHash: "prior",
    },
  });
  await call(f.req(data, key), 409);
  assert.equal(await count(), 0);
  assert.equal(await f.db.workspaceReceipt.count({ where: { teamId } }), 0);
  await f.db.capTableSandboxUsageEvent.delete({ where: { id: event.id } });
  await call(f.req(data, key), 201);
  assert.equal(await count(), 1);
});

test("tier freeze keeps a scenario readable and archive also denies its export", async (t) => {
  const tiers = require("../../app/api/v2/docusend_papermaker/multi-tier-virtual-data-rooms-vdr/route");
  process.env.VDR_AUDIT_HMAC_SECRET = randomUUID();
  const f = await fixture(t),
    room = await f.room();
  const { target: roomId } = await call(
    f.req({ dataroomId: room.id, tierLevel: "TIER_3" }),
    201,
    tiers,
  );
  const { target: id } = await call(f.req(sample(room.id)), 201);
  const change = (expectedVersion, status) =>
    call(
      f.req({ roomId, expectedVersion, status }, undefined, f.token, "PATCH"),
      200,
      tiers,
    );
  await change(1, "FROZEN");
  await call(download(f, id, 1), 200);
  await call(f.req(sample(room.id)), 404);
  await call(f.req({ id, version: 1 }, undefined, f.token, "DELETE"), 404);
  await change(2, "ACTIVE");
  await change(3, "ARCHIVED");
  const hidden = await call(f.req(), 200);
  assert.deepEqual(hidden.rooms, []);
  assert.deepEqual(hidden.models, []);
  await call(download(f, id, 1), 404, alias);
  assert.equal(
    await f.db.capTableSandboxUsageEvent.count({ where: { modelId: id } }),
    1,
  );
  await change(4, "ACTIVE");
  await call(download(f, id, 1), 200);
});
