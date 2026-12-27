const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture, request, exercise } = require("./exercise.cjs");
const { seed } = require("./reading-fixture.cjs");
const api = require("../../app/api/v2/docusend_papermaker/tracked-page-by-page-investor-analytics/route");
test("verified external sessions, clipped overlaps, small groups, replay, revoked visits and archival", async (t) => {
  const f = await fixture(t),
    { db, teamId, req } = f,
    { reader, now, file } = await seed(f);
  const a = await reader(),
    b = await reader();
  await reader(f.email);
  const cmd = { attachmentId: file.id };
  await request(api, req(cmd), 409);
  await reader();
  await a.sample(1, now + 2000, "repeat");
  await a.sample(1, now + 2000, "repeat");
  await b.sample(2, now + 1000);
  await a.sample(2, now + 100000);
  assert.equal(await db.investorPageDwellEvent.count({ where: { teamId } }), 5);
  const id = await exercise(t, f, api, api, cmd, () =>
    db.investorReadingReport.count({ where: { teamId } }),
  );
  const list = async () => (await request(api, req(), 200)).reports;
  const [r] = await list();
  assert.deepEqual(r.pages, [{ pageNumber: 1, readers: 3, dwellMs: 17000 }]);
  assert.doesNotMatch(JSON.stringify(r), /email|viewerId|viewerHash/);
  const change = (version, method = "PATCH") =>
    req({ id, version }, undefined, f.token, method);
  await request(api, change(1), 200);
  await request(api, change(1), 409);
  await db.view.update({
    where: { id: a.parent.id },
    data: { isArchived: true },
  });
  assert.deepEqual((await list())[0].pages, []);
  await request(api, change(2), 409);
  await request(api, change(2, "DELETE"), 200);
  assert.deepEqual(await list(), []);
  await request(api, req({ attachmentId: "missing" }), 404);
});
test("original Prisma adapter scopes lookup, optimistic updates and cascading events", async (t) => {
  const f = await fixture(t),
    o = await fixture(t);
  const {
    PrismaInvestorAnalyticsRepository,
  } = require("../../lib/investor-analytics");
  const repo = new PrismaInvestorAnalyticsRepository(),
    teamId = f.teamId;
  const data = {
    teamId,
    idempotencyKey: "one",
    documentId: "doc",
    linkId: "link",
    viewerHash: "hash",
    totalPages: 1,
    totalDwellMs: 0,
    completionRate: 0,
    status: "ACTIVE",
    version: 1,
    auditChecksum: "test",
    payloadJson: {},
    createdByUserId: f.userId,
  };
  const { id } = await repo.createSession(data);
  assert.equal((await repo.findByIdempotencyKey(teamId, "one")).id, id);
  assert.equal((await repo.listSessions(teamId, "doc")).length, 1);
  assert.equal((await repo.listSessions(o.teamId)).length, 0);
  const patch = {
    teamId,
    sessionId: id,
    expectedVersion: 1,
    totalDwellMs: 5000,
    completionRate: 1,
    status: "COMPLETED",
    auditChecksum: "updated",
  };
  assert.equal((await repo.updateSessionWithVersion(patch)).version, 2);
  assert.equal(await repo.updateSessionWithVersion(patch), null);
  await repo.appendPageEvent({
    teamId,
    sessionId: id,
    pageNumber: 1,
    dwellMs: 5000,
    serverLatency: 50,
    auditChecksum: "test",
  });
  assert.equal((await repo.listPageEvents(teamId, id)).length, 1);
  assert.equal(await repo.deleteSessionCascade(o.teamId, id), false);
  assert.equal(await repo.deleteSessionCascade(teamId, id), true);
  assert.deepEqual(await repo.listPageEvents(teamId, id), []);
});
test("legacy routes handle absent headers, malformed input and inaccessible sessions", async (t) => {
  const h = require("../../app/api/v2/docusend_papermaker/tracked-page-by-page-investor-analytics/handlers");
  const f = await fixture(t);
  for (const handler of [
    h.handleCreateAnalyticsSession,
    h.handleRecordPageDwell,
  ]) {
    assert.equal(
      (
        await handler(
          new Request("http://localhost", { method: "POST", body: "{" }),
        )
      ).status,
      400,
    );
    const empty = f.req({});
    empty.headers.delete("idempotency-key");
    assert.ok([400, 404].includes((await handler(empty)).status));
    assert.equal(
      (
        await handler(
          new Request("http://localhost", { method: "POST", body: "{}" }),
        )
      ).status,
      400,
    );
  }
  assert.equal((await h.handleListAnalyticsSessions(f.req())).status, 200);
  assert.equal((await h.handleDeleteAnalyticsSession(f.req())).status, 400);
});
test("measurement configuration failure leaves reading available without persisting unverifiable rows", async (t) => {
  const f = await fixture(t);
  const { reader } = await seed(f);
  const warning = t.mock.method(console, "warn", () => {});
  const original = process.env.WORKSPACE_EVIDENCE_SECRET;
  try {
    delete process.env.WORKSPACE_EVIDENCE_SECRET;
    const { child } = await reader();
    assert.ok(child.id);
    assert.ok(
      warning.mock.calls.some(
        (c) => c.arguments[0] === "Investor measurement unavailable",
      ),
    );
    assert.equal(
      await f.db.investorAnalyticsSession.count({
        where: { teamId: f.teamId },
      }),
      0,
    );
  } finally {
    process.env.WORKSPACE_EVIDENCE_SECRET = original;
  }
});
