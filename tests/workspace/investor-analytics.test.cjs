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

test("OWN-03 streams bounded report progress, revalidates the actor and shares REST receipts", async (t) => {
  const grpc = require("@grpc/grpc-js");
  const { Reading, start } = require("../../workers/investor-reports.cjs");
  const f = await fixture(t),
    other = await fixture(t);
  const { reader, file } = await seed(f);
  await reader();
  await reader();
  await reader();
  const listener = await start(0);
  const client = new Reading(
    "127.0.0.1:" + listener.port,
    grpc.credentials.createInsecure(),
  );
  t.after(() => {
    client.close();
    listener.close();
  });
  const open = (token = f.token) => {
    const metadata = new grpc.Metadata();
    metadata.set("authorization", "Bearer " + token);
    metadata.set("workspace", f.teamId);
    const stream = client.refresh(metadata, { deadline: Date.now() + 30000 });
    return { stream, it: stream[Symbol.asyncIterator]() };
  };
  const msg = {
    schemaVersion: 1,
    attachmentId: file.id,
    key: crypto.randomUUID(),
  };
  const call = async (c, command) => {
    c.stream.write(command);
    const progress = (await c.it.next()).value;
    assert.equal(progress.key, command.key);
    if (progress.phase === "PROCESSING") return (await c.it.next()).value;
    return progress;
  };
  const one = async (token) => {
    const c = open(token);
    const res = await call(c, msg);
    c.stream.end();
    assert.ok((await c.it.next()).done);
    return res;
  };
  assert.equal((await one("invalid-token")).status, 401);
  assert.equal((await one(other.token)).status, 403);
  const c = open();
  assert.equal((await call(c, { ...msg, schemaVersion: 2 })).status, 400);
  const times = [];
  for (let i = 0; i < 20; i++) {
    const at = performance.now();
    const item = await call(c, { ...msg, key: crypto.randomUUID() });
    times.push(performance.now() - at);
    assert.equal(item.status, 201);
    assert.equal(item.phase, "COMMITTED");
    assert.equal(
      item.eventType,
      "com.signet.r35.tracked_page_by_page_investor_analytics.v1",
    );
  }
  const p95 = times.sort((a, b) => a - b)[18];
  console.log("F02 gRPC fresh report p95 ms", p95);
  assert.ok(p95 < 650, "Report processing exceeded the p95 budget");
  const requests = Array.from({ length: 5 }, () => one(f.token));
  const results = await Promise.all(requests);
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.replayed).length, 4);
  const { target } = await request(
    api,
    f.req({ attachmentId: file.id }, msg.key),
    200,
  );
  assert.deepEqual([...new Set(results.map((r) => r.reportId))], [target]);
  assert.equal(
    (await call(c, { ...msg, attachmentId: "another" })).status,
    409,
  );
  const where = { userId_teamId: { userId: f.userId, teamId: f.teamId } };
  await f.db.userTeam.update({ where, data: { blockedAt: new Date() } });
  const denied = await call(c, msg);
  assert.equal(denied.status, 403);
  assert.ok(!denied.reportId);
  c.stream.end();
  assert.ok((await c.it.next()).done);
  assert.equal(
    await f.db.investorReadingReport.count({ where: { teamId: f.teamId } }),
    21,
  );
});

test("reassigning a verified visit cannot preserve or extend the original reader's report", async (t) => {
  const f = await fixture(t),
    { db, req, teamId } = f;
  const { reader, file, room, now } = await seed(f);
  const a = await reader(),
    b = await reader();
  await reader();
  const cmd = { attachmentId: file.id };
  await request(api, req(cmd), 201);
  const read = async () => (await request(api, req(), 200)).reports[0];
  const suppressed = async () => {
    const row = await read();
    assert.equal(row.stale, true);
    assert.deepEqual(row.pages, []);
    assert.equal(
      (await request(api, req(cmd), 409)).error.code,
      "INSUFFICIENT_COHORT",
    );
  };
  const change = (id, data) => db.view.update({ where: { id }, data });
  assert.equal((await read()).pages[0].readers, 3);
  await change(a.child.id, { dataroomViewId: b.parent.id });
  await suppressed();
  await change(a.child.id, { dataroomViewId: a.parent.id });
  await change(a.parent.id, { viewerId: b.viewer.id });
  await suppressed();
  await change(a.parent.id, { viewerId: a.viewer.id });
  const different = await db.link.create({
    data: { teamId, dataroomId: room.id, linkType: "DATAROOM_LINK" },
  });
  await change(a.parent.id, { linkId: different.id });
  await suppressed();
  await change(a.parent.id, { linkId: a.parent.linkId });
  assert.equal((await read()).stale, false);
  await db.viewer.update({
    where: { id: a.viewer.id },
    data: { email: "another-reader@example.invalid" },
  });
  await a.sample(1, now + 500);
  await suppressed();
  assert.equal(await db.investorPageDwellEvent.count({ where: { teamId } }), 3);
});

test("MIME-only PDFs use the same capture and report eligibility checks", async (t) => {
  const f = await fixture(t);
  const { doc, file, reader } = await seed(f);
  const where = { documentId: doc.id, isPrimary: true };
  await f.db.documentVersion.updateMany({
    where,
    data: { type: null, contentType: "application/pdf" },
  });
  await reader();
  await reader();
  await reader();
  const count = () =>
    f.db.investorPageDwellEvent.count({ where: { teamId: f.teamId } });
  assert.equal(await count(), 3);
  const cmd = { attachmentId: file.id };
  await request(api, f.req(cmd), 201);
  const active = await request(api, f.req(), 200);
  assert.deepEqual(
    active.documents.map((item) => item.id),
    [file.id],
  );
  assert.deepEqual(active.reports[0].pages, [
    { pageNumber: 1, readers: 3, dwellMs: 15000 },
  ]);
  await f.db.documentVersion.updateMany({
    where,
    data: { contentType: "text/plain" },
  });
  await reader();
  assert.equal(await count(), 3);
  assert.deepEqual((await request(api, f.req(), 200)).reports, []);
  await request(api, f.req(cmd), 404);
});

test("capture rejects a visit reassigned after the reading route verified its session", async (t) => {
  const { capture } = require("../../lib/investor-analytics/capture");
  const f = await fixture(t);
  const { doc, reader, link, room, now } = await seed(f);
  const current = await reader();
  process.env.INVESTOR_PAGE_MEASUREMENT_ENABLED = "false";
  const previous = await reader();
  process.env.INVESTOR_PAGE_MEASUREMENT_ENABLED = "true";
  const input = {
    viewId: previous.child.id,
    parentId: previous.parent.id,
    roomId: room.id,
    viewerId: previous.viewer.id,
    linkId: link.id,
    documentId: doc.id,
    versionNumber: 1,
    page: 1,
    duration: 5000,
    end: now,
    eventId: "delayed",
  };
  await f.db.view.updateMany({
    where: { id: { in: [previous.child.id, previous.parent.id] } },
    data: { viewerId: current.viewer.id },
  });
  const count = () =>
    f.db.investorPageDwellEvent.count({ where: { teamId: f.teamId } });
  assert.equal(await count(), 1);
  await capture(input);
  assert.equal(await count(), 1);
  await capture({ ...input, viewerId: current.viewer.id, eventId: "fresh" });
  assert.equal(await count(), 2);
});
