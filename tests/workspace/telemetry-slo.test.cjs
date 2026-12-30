const assert = require("node:assert/strict");
const { test } = require("node:test");
const { fixture, exercise, request } = require("./exercise.cjs");
const api = require("../../app/api/v2/docusend_papermaker/telemetry-slo/route");
const alias = require("../../app/api/v2/docusend_papermaker/r07-telemetry-error-usage-metering-hook/route");
const {
  workspaceEndpoint,
  OperationError,
} = require("../../lib/workspace-operations/endpoint");
const cmd = { serviceName: "room-sync", windowMinutes: 5, sloTargetPct: 99 };
test("operation health excludes invalid and late traffic, reports measured units and protects revisions", async (t) => {
  const f = await fixture(t),
    { teamId, db } = f;
  await request(api, f.req(cmd), 409);
  const handler = workspaceEndpoint({
    feature: cmd.serviceName,
    read: async () => ({ ok: true }),
    write: async () => ({ target: "ok", revision: 1 }),
  });
  await request(
    { POST: handler },
    f.req({ note: "sensitive" }, "same-key"),
    201,
  );
  await request(
    { POST: handler },
    f.req({ note: "sensitive" }, "same-key"),
    200,
  );
  const rows = await db.workspaceSpan.findMany({
    where: { teamId, feature: cmd.serviceName },
  });
  assert.equal(rows.length, 2);
  assert.equal(
    rows.reduce((a, r) => a + r.units, 0),
    1,
  );
  await db.workspaceSpan.createMany({
    data: [500, 250, 499, 3000, 700].map((latencyMs, i) => ({
      id: crypto.randomUUID(),
      teamId,
      feature: cmd.serviceName,
      units: 0,
      latencyMs,
      status: [503, 200, 404, 500, 503][i],
      sampled: true,
      verb: "GET",
      observedAt: new Date(Date.now() + [0, 0, 0, -3600000, 3600000][i]),
    })),
  });
  const id = await exercise(t, f, api, alias, cmd, () =>
    db.telemetrySloWindow.count({ where: { teamId } }),
  );
  const query = () => f.req(undefined, undefined, f.token, "GET", "&id=" + id);
  const {
    windows: [w],
  } = await request(api, query(), 200);
  assert.equal(w.totalTraces, 4);
  assert.equal(w.errorTraces, 1);
  assert.equal(w.errorBudgetPct, 0);
  assert.equal(w.report.units, 1);
  assert.equal(w.report.buckets[3].count, 4);
  assert.equal(w.p95LatencyMs, Math.max(500, ...rows.map((x) => x.latencyMs)));
  assert.doesNotMatch(JSON.stringify(w), /sensitive|same-key/);
  const update = (version, method = "PATCH") =>
    f.req({ id, version }, undefined, f.token, method);
  await request(api, update(1), 200);
  await request(api, update(1), 409);
  assert.equal(
    (await request(api, query(), 200)).windows[0].status,
    "REVIEWED",
  );
  const row = await db.telemetrySloWindow.update({
    where: { id },
    data: { errorTraces: 5 },
  });
  await request(api, query(), 409);
  await db.telemetrySloWindow.update({
    where: { id },
    data: { errorTraces: 1 },
  });
  await request(alias, update(row.version, "DELETE"), 200);
  await request(alias, query(), 404);
  await request(api, update(3), 404);
});
test("service cooldown spans workers and the collector cannot undo an acknowledged write", async (t) => {
  const f = await fixture(t),
    { db, teamId } = f;
  const feature = "measured";
  const spec = {
    feature,
    read: async () => {
      throw new OperationError(503, "DOWN");
    },
    write: async () => ({ target: "created", revision: 1 }),
  };
  for (let i = 0; i < 5; i++)
    await request({ GET: workspaceEndpoint(spec) }, f.req(), 503);
  assert.equal(
    (await request({ GET: workspaceEndpoint(spec) }, f.req(), 503)).error.code,
    "SERVICE_COOLDOWN",
  );
  assert.equal(
    await db.workspaceSpan.count({
      where: { teamId, feature, status: 503, sampled: true },
    }),
    6,
  );
  const where = { teamId_feature: { teamId, feature } };
  await db.workspaceWindow.update({ where, data: { resumeAt: new Date(0) } });
  const real = db.workspaceSpan.create;
  db.workspaceSpan.create = async () => {
    throw Error("collector unavailable");
  };
  try {
    await request({ POST: workspaceEndpoint(spec) }, f.req({}), 201);
  } finally {
    db.workspaceSpan.create = real;
  }
  assert.equal(await db.workspaceReceipt.count({ where: { teamId } }), 1);
});

test("original adapter rejects an invalid window before invoking the collector", async (t) => {
  const f = await fixture(t);
  const telemetry = require("../../lib/telemetry-slo");
  const legacy = require("../../app/api/v2/docusend_papermaker/telemetry-slo/handlers");
  const rejected = await legacy.handleGetTelemetrySlo(
    f.req(undefined, undefined, f.token, "GET", "&limit=0"),
  );
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json()).error.code, "VALIDATION_ERROR");
  const r = await legacy.handlePostTelemetrySlo(
    f.req({ traces: [], windowMinutes: 0 }),
  );
  assert.equal(r.status, 400);
  const unavailable = await legacy.handleGetTelemetrySlo(f.req(), {
    service: {
      listWindows: async () => {
        throw new telemetry.TelemetrySloError(
          429,
          "OVER_LIMIT",
          "Retry later",
          undefined,
          5,
        );
      },
    },
  });
  assert.equal(unavailable.status, 429);
  assert.equal(
    await f.db.telemetrySloWindow.count({ where: { teamId: f.teamId } }),
    0,
  );
});

test("server-measured multi-unit operations keep a trace without collecting identifiers", async (t) => {
  const { measure } = require("../../lib/workspace-operations/measure");
  const f = await fixture(t),
    { teamId, db } = f;
  const feature = "billable-export";
  await db.workspaceWindow.create({ data: { teamId, feature, count: 1 } });
  await measure({
    teamId,
    feature,
    verb: "POST",
    start: performance.now(),
    status: 201,
    units: 3,
  });
  const span = await db.workspaceSpan.findFirstOrThrow({
    where: { teamId, feature },
  });
  assert.equal(span.sampled, true);
  assert.equal(span.units, 3);
  const { target } = await request(
    api,
    f.req({ ...cmd, serviceName: feature }),
    201,
  );
  const row = await db.telemetrySloWindow.findFirstOrThrow({
    where: { teamId, id: target },
  });
  assert.equal(row.sampledTraces, 1);
  assert.equal(row.payloadJson.units, 3);
});

test("a committed workspace charge retains its tail trace and replay never bills twice", async (t) => {
  const f = await fixture(t);
  const { teamId, db } = f;
  const feature = "bulk-export";
  const run = workspaceEndpoint({
    feature,
    read: async () => ({}),
    write: async () => ({ target: "export", revision: 1, units: 7 }),
  });
  for (const status of [201, 200]) {
    const response = await request(
      { POST: run },
      f.req({ units: 500 }, "bulk-export-key"),
      status,
    );
    assert.equal(response.replayed, status === 200);
    assert.equal("units" in response, false);
  }
  const { target } = await request(
    api,
    f.req({ ...cmd, serviceName: feature }),
    201,
  );
  const {
    windows: [window],
  } = await request(
    api,
    f.req(undefined, undefined, f.token, "GET", "&id=" + target),
    200,
  );
  assert.equal(window.totalTraces, 2);
  assert.equal(window.report.units, 7);
  assert.deepEqual(
    window.report.samples.filter((s) => s.units > 0).map((s) => s.units),
    [7],
  );
  assert.equal(
    await db.workspaceReceipt.count({ where: { teamId, feature } }),
    1,
  );
});

test("invalid charges roll back and collector outages cannot prevent a cooldown", async (t) => {
  const f = await fixture(t);
  const { teamId, db } = f;
  const feature = "invalid-meter";
  const original = db.workspaceSpan.create;
  db.workspaceSpan.create = async () => {
    throw Error("collector unavailable");
  };
  try {
    for (const units of [-1, 1.5, 2 ** 31, NaN, Infinity]) {
      const run = workspaceEndpoint({
        feature,
        read: async () => ({}),
        write: async ({ tx }) => {
          await tx.team.update({
            where: { id: teamId },
            data: { name: "rolled back" },
          });
          return { target: "export", revision: 1, units };
        },
      });
      const failed = await request({ POST: run }, f.req({}), 503);
      assert.equal(failed.error.code, "INVALID_METERING_UNITS");
    }
    const read = workspaceEndpoint({ feature, read: async () => ({}) });
    assert.equal(
      (await request({ GET: read }, f.req(), 503)).error.code,
      "SERVICE_COOLDOWN",
    );
  } finally {
    db.workspaceSpan.create = original;
  }
  assert.equal(
    await db.workspaceReceipt.count({ where: { teamId, feature } }),
    0,
  );
  assert.notEqual(
    (await db.team.findUniqueOrThrow({ where: { id: teamId } })).name,
    "rolled back",
  );
});
