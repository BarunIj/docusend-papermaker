const assert = require("node:assert/strict");
const { test } = require("node:test");
const { fixture, request } = require("./exercise.cjs");
const meter = require("../../app/api/v2/docusend_papermaker/telemetry-slo/route");

// Node runs this test file in its own process. Keep the real route, access
// check, collector, PostgreSQL and report. Replace only external boundaries.
let session, provider;
const pending = new Set();
function boundary(name, value) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports: value };
}
boundary("next-auth/next", { getServerSession: async () => session });
boundary("../../lib/auth/auth-options", { authOptions: {} });
boundary("../../lib/jackson", {
  jacksonProduct: "doc-test",
  jackson: async () => ({ directorySyncController: { directories: provider } }),
});
boundary("@vercel/functions", { waitUntil: (task) => pending.add(task) });
const api = require("../../app/(ee)/api/teams/[teamId]/directory-sync/route");
const {
  recordDirectorySync,
} = require("../../telemetry/otel/r07_telemetry_error_usage_metering_hook_adapter");
async function flush() {
  await Promise.all(pending);
  pending.clear();
}

async function setup(t) {
  const f = await fixture(t);
  const { teamId, userId, db } = f;
  await db.team.update({
    where: { id: teamId },
    data: { plan: "datarooms-premium", ssoEnabled: true },
  });
  session = { user: { id: userId } };
  const calls = [];
  const owned = "secret-old-id";
  provider = {
    async getByTenantAndProduct(team, product) {
      calls.push(["lookup", team, product]);
      return { data: [{ id: owned, bearerToken: "secret-credential" }] };
    },
    async create({ tenant, product }) {
      calls.push(["create", tenant, product]);
      return { data: { id: "secret-new-id" } };
    },
    async delete(id) {
      calls.push(["delete", id]);
      return {};
    },
  };
  t.after(flush);
  async function call(verb, status, body, team = teamId) {
    const res = await api[verb](f.req(body, undefined, f.token, verb), {
      params: Promise.resolve({ teamId: team }),
    });
    assert.equal(res.status, status, verb);
    return res.json();
  }
  const spans = async () => {
    await flush();
    return db.workspaceSpan.findMany({
      where: { teamId, feature: "directory-sync" },
    });
  };
  return { ...f, call, calls, owned, spans };
}

test("directory activity requires current active admin membership and tenant-owned IDs", async (t) => {
  const f = await setup(t);
  const other = await fixture(t);
  const { teamId, userId, db, call, calls } = f;
  await call("GET", 401, undefined, other.teamId);
  session = null;
  await call("GET", 401);
  session = { user: { id: (await f.person("MEMBER")).userId } };
  await call("GET", 401);
  session = { user: { id: userId } };
  const set = (data) =>
    db.userTeam.update({ where: { userId_teamId: { userId, teamId } }, data });
  await set({ blockedAt: new Date() });
  await call("POST", 401, {});
  await set({ blockedAt: null, status: "INACTIVE" });
  await call("DELETE", 401, { directoryId: f.owned });
  assert.equal(pending.size, 0);
  assert.deepEqual(calls, []);
  await set({ status: "ACTIVE" });
  await call("DELETE", 400, {});
  await call("POST", 400, { type: "unregistered" });
  await call("POST", 404, { currentDirectoryId: "secret-other-id" });
  await call("DELETE", 404, { directoryId: "secret-other-id" });
  assert.deepEqual(calls, Array(2).fill(["lookup", teamId, "doc-test"]));
  assert.deepEqual(
    (await f.spans()).map((s) => s.units),
    [0, 0, 0, 0],
  );
  assert.equal(
    await db.workspaceSpan.count({ where: { teamId: other.teamId } }),
    0,
  );
  await request(
    meter,
    f.req({
      serviceName: "directory-sync",
      windowMinutes: 5,
      sloTargetPct: 99,
    }),
    409,
  );
});

test("plan and SSO gates never call the provider or charge an operation", async (t) => {
  const { teamId, db, call, calls, spans } = await setup(t);
  await db.team.update({ where: { id: teamId }, data: { ssoEnabled: false } });
  assert.deepEqual(await call("GET", 200), { directories: [] });
  await call("POST", 403, {});
  await db.team.update({
    where: { id: teamId },
    data: { plan: "free", ssoEnabled: true },
  });
  await call("POST", 403, {});
  assert.deepEqual(calls, []);
  const rows = await spans();
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.units === 0));
});

test("directory replacements, deletes and a degraded GET feed a real signed SLO window", async (t) => {
  const f = await setup(t);
  const { teamId, call, calls, owned } = f;
  assert.equal((await call("GET", 200)).directories[0].id, owned);
  await call("POST", 201, {
    name: "secret-name",
    currentDirectoryId: owned,
    units: 800,
  });
  await call("DELETE", 200, { directoryId: owned });
  assert.deepEqual(calls, [
    ["lookup", teamId, "doc-test"],
    ["lookup", teamId, "doc-test"],
    ["create", teamId, "doc-test"],
    ["delete", owned],
    ["lookup", teamId, "doc-test"],
    ["delete", owned],
  ]);
  provider.getByTenantAndProduct = async () => {
    throw new Error("Missing Jackson DB URL secret-host");
  };
  assert.deepEqual(await call("GET", 200), { directories: [] });
  const rows = await f.spans();
  assert.equal(rows.length, 4);
  assert.doesNotMatch(JSON.stringify(rows), /secret-/);
  assert.ok(rows.some((s) => s.status === 503 && s.sampled && s.units === 0));
  assert.ok(rows.some((s) => s.status === 201 && s.sampled && s.units === 2));
  const config = {
    serviceName: "directory-sync",
    windowMinutes: 5,
    sloTargetPct: 99,
  };
  await request(meter, f.req(config), 201);
  const {
    services,
    windows: [window],
  } = await request(meter, f.req(), 200);
  assert.ok(services.includes(config.serviceName));
  assert.equal(window.totalTraces, 4);
  assert.equal(window.errorTraces, 1);
  assert.equal(window.report.units, 3);
  assert.equal(window.status, "SLO_BREACHED");
  assert.doesNotMatch(JSON.stringify(window), /secret-/);
});

test("only committed directory changes count, including a partial replacement", async (t) => {
  const { call, calls, owned, spans } = await setup(t);
  provider.create = async () => ({ error: { message: "rejected" } });
  await call("POST", 400, { currentDirectoryId: owned });
  assert.equal(calls.length, 1);
  provider.create = async () => ({ data: { id: "new" } });
  provider.delete = async () => ({ error: { message: "cannot remove" } });
  await call("POST", 502, { currentDirectoryId: owned });
  await call("DELETE", 400, { directoryId: owned });
  provider.getByTenantAndProduct = async () => ({
    error: { message: "secret-lookup" },
  });
  await call("DELETE", 500, { directoryId: owned });
  const rows = await spans();
  assert.equal(rows.length, 4);
  assert.equal(
    rows.reduce((n, s) => n + s.units, 0),
    1,
  );
  assert.ok(rows.some((s) => s.status === 502 && s.units === 1 && s.sampled));
  assert.ok(rows.some((s) => s.status === 500 && s.units === 0 && s.sampled));
});

test("a collector outage cannot roll back a directory mutation or disclose the exception", async (t) => {
  const { db, call, spans } = await setup(t);
  const log = t.mock.method(console, "warn", () => {});
  await db.$executeRaw`ALTER TABLE "WorkspaceSpan" ADD CONSTRAINT directory_collector_down CHECK (feature <> 'directory-sync') NOT VALID`;
  try {
    assert.equal((await call("POST", 201, {})).data.id, "secret-new-id");
    await flush();
  } finally {
    await db.$executeRaw`ALTER TABLE "WorkspaceSpan" DROP CONSTRAINT directory_collector_down`;
  }
  assert.deepEqual(
    log.mock.calls.map((c) => c.arguments),
    [["Directory measurements unavailable"]],
  );
  await call("POST", 201, {});
  assert.deepEqual(
    (await spans()).map((s) => s.units),
    [1],
  );
});

test("a burst crossing the batch boundary retains every slow trace and isolates tenants", async (t) => {
  const f = await setup(t);
  const other = await fixture(t);
  for (let i = 0; i < 257; i++)
    recordDirectorySync(f.teamId, "GET", performance.now() - 500, 200, 0);
  recordDirectorySync(other.teamId, "GET", performance.now(), 503, 0);
  assert.equal(pending.size, 3);
  const rows = await f.spans();
  assert.equal(rows.length, 257);
  assert.ok(
    rows.every((s) => s.sampled && s.latencyMs >= 500 && s.status === 200),
  );
  assert.equal(
    await f.db.workspaceSpan.count({
      where: { teamId: other.teamId, status: 503, sampled: true },
    }),
    1,
  );
});
