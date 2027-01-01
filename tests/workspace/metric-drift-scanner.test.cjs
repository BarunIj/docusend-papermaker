const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture, request, exercise } = require("./exercise.cjs");
const api = require("../../app/api/v2/docusend_papermaker/metric-drift-scanner/route");
const alias = require("../../app/api/v2/docusend_papermaker/cross-document-contradiction-metric-drift-scanner/route");

const { attach, pdf } = require("./source-fixture.cjs");
test("read PDF lines and XLSX cells, compare exact decimal values and invalidate superseded rates", async (t) => {
  const f = await fixture(t),
    { db, teamId, req } = f,
    room = await f.room();
  const fx = {
    WORKSPACE_METRIC_FX: JSON.stringify({
      period: "FY2025",
      asOf: "2025-12-31T00:00:00Z",
      source: "Fixture closing rates",
      usd: { EUR: "1.25" },
    }),
  };
  const a = await attach(f, room, "Deck", [
    await pdf(["ARR FY2025 USD 100.005"]),
  ]);
  const x = require("xlsx"),
    book = x.utils.book_new();
  x.utils.book_append_sheet(
    book,
    x.utils.aoa_to_sheet([["ARR", "FY2025", "EUR", 100]]),
    "Accounts",
  );
  const b = await attach(
    f,
    room,
    "Model",
    [x.write(book, { type: "buffer", bookType: "xlsx" })],
    "sheet",
  );
  const cmd = { first: a.id, second: b.id, metric: "ARR" };
  delete process.env.WORKSPACE_METRIC_FX;
  await request(api, req(cmd), 409);
  Object.assign(process.env, fx);
  const id = await exercise(t, f, api, alias, cmd, () =>
    db.metricDriftScan.count({ where: { teamId } }),
  );
  const read = async () => (await request(api, req(), 200)).reports;
  const report = (await read())[0].result;
  assert.equal(report.left.usd, "100.01");
  assert.equal(report.left.box.length, 4);
  assert.equal(report.right.location, "Accounts!A1,B1,C1,D1");
  assert.equal(report.delta, "24.99");
  const decide = (version) =>
    req({ id, version, decision: "CONFIRMED" }, undefined, f.token, "PATCH");
  await request(api, decide(1), 200);
  await request(api, decide(1), 409);
  assert.equal((await read())[0].status, "CONFIRMED");
  process.env.WORKSPACE_METRIC_FX = fx.WORKSPACE_METRIC_FX.replace(
    "1.25",
    "1.26",
  );
  assert.equal((await read())[0].result, null);
  await request(api, decide(2), 409);
  await request(
    api,
    req({ id, version: 2 }, undefined, f.token, "DELETE"),
    200,
  );
  assert.deepEqual(await read(), []);
  for (const [line, status] of [
    ["ARR FY2024 USD 123", 409],
    ["ARR FY2025 GBP 999", 409],
    ["ARR USD 456", 422],
    ["ARR FY2025 USD 0.0001M", 201],
  ]) {
    const c = await attach(f, room, "Other", [Buffer.from(line)], "csv");
    await request(api, req({ ...cmd, second: c.id }), status);
  }
  await request(api, req({ ...cmd, second: "invalid" }), 404);
  await request(api, req({ ...cmd, metric: "Missing" }), 400);
});
test("original repository revision and tenant constraints", async (t) => {
  const { teamId, userId } = await fixture(t);
  const {
    PrismaMetricDriftScannerRepository,
  } = require("../../lib/metric-drift-scanner");
  const repo = new PrismaMetricDriftScannerRepository(),
    data = {
      teamId,
      idempotencyKey: "test",
      metricName: "ARR",
      sourceDocId: "p",
      comparisonDocId: "s",
      variancePct: 10,
      status: "CONTRADICTION",
      version: 1,
      auditChecksum: "a",
      payloadJson: {},
      createdByUserId: userId,
    };
  const { id } = await repo.create(data);
  assert.equal((await repo.findByIdempotencyKey(teamId, "test")).id, id);
  assert.equal((await repo.listByTeam(teamId, data)).length, 1);
  assert.equal((await repo.listByTeam(teamId)).length, 1);
  const patch = { ...data, id, expectedVersion: 1, status: "CONFIRMED" };
  assert.equal((await repo.updateWithOptimisticLock(patch)).version, 2);
  assert.equal(await repo.updateWithOptimisticLock(patch), null);
  assert.ok(await repo.deleteById(teamId, id));
  assert.equal(await repo.findById(teamId, id), null);
});
