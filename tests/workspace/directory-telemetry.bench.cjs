// Run separately from the coverage-instrumented tests on a quiet host.
// Compare the Node CPU of authenticated reads with the incremental CPU of
// collecting the same number of spans, including batch writes and cleanup.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { fixture } = require("./fixtures.cjs");

function replace(name, value) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports: value };
}

function cpu(start) {
  const usage = process.cpuUsage(start);
  return usage.user + usage.system;
}

test("directory observation CPU per authenticated GET under burst load", async (t) => {
  const f = await fixture(t);
  const { teamId, userId, db } = f;
  await db.team.update({
    where: { id: teamId },
    data: { plan: "datarooms-premium", ssoEnabled: true },
  });
  const pending = new Set();
  const { waitUntil } = require("@vercel/functions");
  replace("@vercel/functions", {
    waitUntil(task) {
      waitUntil(task);
      pending.add(task);
    },
  });
  const adapter =
    "../../telemetry/otel/r07_telemetry_error_usage_metering_hook_adapter";
  const { recordDirectorySync } = require(adapter);
  replace(adapter, { recordDirectorySync() {} });
  replace("next-auth/next", {
    getServerSession: async () => ({ user: { id: userId } }),
  });
  replace("../../lib/auth/auth-options", { authOptions: {} });
  replace("../../lib/jackson", {
    jacksonProduct: "doc-test",
    jackson: async () => ({
      directorySyncController: {
        directories: {
          getByTenantAndProduct: async () => ({
            data: [{ id: "local-directory" }],
          }),
        },
      },
    }),
  });
  const route = require("../../app/(ee)/api/teams/[teamId]/directory-sync/route");
  const context = { params: Promise.resolve({ teamId }) };
  const width = 256;
  const rounds = 8;
  async function baseline() {
    const start = process.cpuUsage();
    for (let i = 0; i < width; i++) {
      const response = await route.GET(f.req(), context);
      assert.equal(response.status, 200);
    }
    return cpu(start);
  }

  async function collector() {
    const start = process.cpuUsage();
    for (let i = 0; i < width; i++)
      recordDirectorySync(teamId, "GET", performance.now(), 200, 0);
    const submission = cpu(start);
    await Promise.all(pending);
    pending.clear();
    return { submission, total: cpu(start) };
  }
  await baseline();
  assert.equal(pending.size, 0);
  await collector();
  let base = 0,
    submit = 0,
    all = 0;
  for (let i = 0; i < rounds; i++) {
    base += await baseline();
    const sample = await collector();
    submit += sample.submission;
    all += sample.total;
  }
  assert.equal(
    await db.workspaceSpan.count({
      where: { teamId, feature: "directory-sync" },
    }),
    (rounds + 1) * width,
  );
  t.diagnostic(
    JSON.stringify({
      width,
      operations: width * rounds,
      baselineUs: base,
      submitUs: submit,
      collectorUs: all,
      submitPct: (100 * submit) / base,
      collectorPct: (100 * all) / base,
    }),
  );
  assert.ok(
    all / base < 0.015,
    "Directory instrumentation exceeded the 1.5% Node CPU limit",
  );
});
