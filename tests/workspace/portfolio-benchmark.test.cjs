const { test } = require("node:test");
const assert = require("node:assert/strict");
const { exercise, request, fixture } = require("./exercise.cjs");
const { seed } = require("./reading-fixture.cjs");
const api = require("../../app/api/v2/docusend_papermaker/portfolio-benchmark/route");
const alias = require("../../app/api/v2/docusend_papermaker/cross-room-portfolio-benchmark-telemetry/route");
test("a single opt-in per current room, 19 to 20 threshold, outliers and immediate revocation", async (t) => {
  const f = await fixture(t),
    { db, teamId, req } = f;
  // Provision the twenty rooms through the same capacity policy as production.
  await db.team.update({
    where: { id: teamId },
    data: { limits: { users: 9, datarooms: 20 } },
  });
  const vars = [
    "PORTFOLIO_POSTHOG_PROJECT_KEY",
    "PORTFOLIO_TELEMETRY_SECRET",
    "PORTFOLIO_TELEMETRY_TEAMS",
  ];
  const old = vars.map((k) => process.env[k]);
  t.after(() =>
    vars.forEach((k, i) => {
      if (old[i] === undefined) delete process.env[k];
      else process.env[k] = old[i];
    }),
  );
  process.env.PORTFOLIO_POSTHOG_PROJECT_KEY = "test-only";
  process.env.PORTFOLIO_TELEMETRY_SECRET = crypto.randomUUID();
  process.env.PORTFOLIO_TELEMETRY_TEAMS = teamId;
  const events = [];
  const capture = t.mock.method(globalThis, "fetch", async (url, options) => {
    events.push({
      url,
      body: JSON.parse(options.body),
      redirect: options.redirect,
    });
    return new Response(null, { status: 204 });
  });
  const cmd = (id) => ({
    attachmentId: id,
    fundingStage: "SEED",
    sector: "Technology",
    closed: false,
  });
  const read = async () => (await request(api, req(), 200)).benchmarks;
  const { file, reader } = await seed(f);
  await request(api, req({ ...cmd(file.id), sampleSizeK: 100 }), 400);
  await request(api, req(cmd("foreign")), 404);
  await reader();
  await reader();
  await request(api, req(cmd(file.id)), 409);
  await reader();
  const id = await exercise(t, f, api, alias, cmd(file.id), () =>
    db.portfolioContribution.count({ where: { teamId } }),
  );
  await request(api, req(cmd(file.id)), 409);
  assert.equal(
    await db.portfolioBenchmarkUsageEvent.count({ where: { teamId } }),
    1,
  );
  let final;
  for (let i = 1; i <= 19; i++) {
    const s = await seed(f);
    if (i === 19) {
      assert.deepEqual(await read(), []);
      await db.documentVersion.updateMany({
        where: { documentId: s.doc.id },
        data: { numPages: 40000 },
      });
    }
    for (let j = 0; j < 3; j++) final = await s.reader();
    await request(api, req({ ...cmd(s.file.id), closed: i <= 10 }), 201);
  }
  assert.equal(events.length, 0);
  const privateRead = (headers) =>
    request(alias, req(undefined, undefined, f.token, "GET", "", headers), 200);
  await privateRead({ dnt: "1" });
  await privateRead({ "sec-gpc": "1" });
  await privateRead({ "sec-gpc": "0, 1" });
  await privateRead({ dnt: "1, 0" });
  process.env.PORTFOLIO_TELEMETRY_TEAMS = "other-team";
  await read();
  assert.equal(events.length, 0);
  process.env.PORTFOLIO_TELEMETRY_TEAMS = teamId;
  const [metric] = await read();
  assert.equal(events.length, 1);
  const { url, body, redirect } = events[0];
  assert.equal(url, "https://us.i.posthog.com/capture/");
  assert.equal(redirect, "error");
  assert.equal(body.event, "portfolio_benchmark_viewed");
  assert.match(body.properties.distinct_id, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(body.properties).sort(), [
    "$geoip_disable",
    "$process_person_profile",
    "distinct_id",
  ]);
  for (const field of [
    teamId,
    f.userId,
    f.email,
    file.id,
    "Technology",
    "SEED",
    "medianDwellSeconds",
  ])
    assert.equal(JSON.stringify(body).includes(field), false);
  await read();
  assert.equal(
    events[1].body.properties.distinct_id,
    body.properties.distinct_id,
  );
  capture.mock.mockImplementation(async () => {
    throw new Error("offline");
  });
  assert.deepEqual((await read())[0], metric);
  delete process.env.PORTFOLIO_POSTHOG_PROJECT_KEY;
  assert.deepEqual(metric, {
    sector: "Technology",
    fundingStage: "SEED",
    sampleSizeK: 20,
    medianSlideCount: 3,
    medianDwellSeconds: 5,
    p75DwellSeconds: 5,
    closeRatePct: 50,
    closedBaseline: null,
  });
  const patch = (version, method = "PATCH") =>
    req({ id, version }, undefined, f.token, method);
  await request(api, patch(1), 200);
  await request(api, patch(1), 409);
  assert.equal((await read())[0].sampleSizeK, 20);
  await db.view.update({
    where: { id: final.parent.id },
    data: { isArchived: true },
  });
  assert.deepEqual(await read(), []);
  await db.view.update({
    where: { id: final.parent.id },
    data: { isArchived: false },
  });
  assert.equal((await read())[0].sampleSizeK, 20);
  await request(api, patch(2, "DELETE"), 200);
  assert.deepEqual(await read(), []);
  const stored = await db.portfolioBenchmarkCohort.findFirstOrThrow({
    where: { teamId },
  });
  assert.equal(stored.status, "SUPPRESSED");
  assert.equal(stored.medianDwellSeconds, 0);
  assert.equal(stored.benchmarkMetricsJson.closed, null);
  assert.equal(await db.portfolioContribution.count({ where: { teamId } }), 19);
});
test("database rejects a foreign usage parent and cascade removes only the matching rows", async (t) => {
  const f = await fixture(t),
    o = await fixture(t),
    { teamId, db } = f;
  const {
    PrismaPortfolioBenchmarkRepository,
  } = require("../../lib/portfolio-benchmark");
  const repo = new PrismaPortfolioBenchmarkRepository();
  const legacy = {
    teamId,
    cohortName: "Test",
    fundingStage: "SEED",
    sector: "Test",
    sampleSizeK: 21,
    kAnonymityMin: 20,
    status: "SUPPRESSED",
    medianSlideCount: 5,
    medianDwellSeconds: 5,
    p75DwellSeconds: 7,
    closeRatePct: 10,
    benchmarkMetricsJson: {},
    cohortDigestHex: "fixture",
    idempotencyKey: "key",
  };
  const { id } = await repo.createCohort(legacy);
  assert.equal((await repo.findCohortByIdempotencyKey(teamId, "key")).id, id);
  assert.equal((await repo.listCohorts(legacy)).length, 1);
  assert.equal(
    (await repo.listCohorts({ teamId, includeDeleted: true })).length,
    1,
  );
  assert.equal(await repo.findCohortById(o.teamId, id), null);
  assert.equal((await repo.updateCohort(teamId, id, 1, legacy)).version, 2);
  assert.equal(await repo.updateCohort(teamId, id, 1, {}), null);
  const e = {
    teamId,
    cohortId: id,
    actorId: f.userId,
    eventType: "COHORT_QUERIED",
    units: 1,
    idempotencyKey: "in-window",
    eventHash: "sample",
    metadataJson: {},
  };
  await assert.rejects(
    db.portfolioBenchmarkUsageEvent.create({
      data: { ...e, teamId: o.teamId },
    }),
    { code: "P2003" },
  );
  const one = await repo.recordUsageEvent(e);
  assert.equal((await repo.recordUsageEvent(e)).id, one.id);
  assert.equal((await repo.listUsageEvents(teamId, id)).length, 1);
  assert.equal(await repo.deleteCohortCascade(o.teamId, id), false);
  assert.ok(await repo.deleteCohortCascade(teamId, id));
  assert.deepEqual(await repo.listUsageEvents(teamId), []);
});

test("MIME-only decks are eligible, but replacing their PDF or moving rooms invalidates consent", async (t) => {
  const f = await fixture(t),
    { db, req } = f;
  const { doc, file, reader, room } = await seed(f);
  const where = { documentId: doc.id, isPrimary: true };
  await db.documentVersion.updateMany({
    where,
    data: { type: null, contentType: "application/pdf" },
  });
  for (let i = 0; i < 3; i++) await reader();
  const cmd = {
    attachmentId: file.id,
    sector: "Technology",
    fundingStage: "SEED",
    closed: false,
  };
  await request(api, req(cmd), 201);
  const read = async () => (await request(api, req(), 200)).contributions[0];
  assert.equal((await read()).stale, false);
  const move = async (dataroomId) =>
    db.dataroomDocument.update({
      where: { id: file.id },
      data: { dataroomId },
    });
  await move((await f.room()).id);
  assert.equal((await read()).stale, true);
  assert.equal((await read()).name, "Unavailable source");
  await move(room.id);
  await db.documentVersion.updateMany({
    where,
    data: { contentType: "text/plain" },
  });
  assert.equal((await read()).stale, true);
  assert.deepEqual((await request(api, req(), 200)).benchmarks, []);
});

test("refresh cannot transfer consent to another document on the same attachment", async (t) => {
  const f = await fixture(t);
  const { db, req, teamId } = f;
  const original = await seed(f);
  const replacement = await seed(f);
  for (let i = 0; i < 3; i++) await original.reader();
  const { target } = await request(
    api,
    req({
      attachmentId: original.file.id,
      sector: "Technology",
      fundingStage: "SEED",
      closed: false,
    }),
    201,
  );
  await db.dataroomDocument.update({
    where: { id: original.file.id },
    data: { documentId: replacement.doc.id },
  });
  const command = (method) =>
    req({ id: target, version: 1 }, undefined, f.token, method);
  await request(alias, command("PATCH"), 404);
  const [value] = (await request(api, req(), 200)).contributions;
  assert.equal(value.name, "Unavailable source");
  assert.equal(value.stale, true);
  const saved = await db.portfolioContribution.findUniqueOrThrow({
    where: { id: target },
  });
  assert.equal(saved.documentId, original.doc.id);
  assert.equal(saved.version, 1);
  assert.equal(
    await db.portfolioBenchmarkUsageEvent.count({ where: { teamId } }),
    1,
  );
  await request(api, command("DELETE"), 200);
  assert.equal(await db.portfolioContribution.count({ where: { teamId } }), 0);
});

test("the closed-deal baseline loses eligibility independently when consent is withdrawn", async (t) => {
  const f = await fixture(t);
  const { db, req, teamId } = f;
  await db.team.update({
    where: { id: teamId },
    data: { limits: { users: 9, datarooms: 21 } },
  });
  const read = async () => (await request(alias, req(), 200)).benchmarks;
  let latest;
  for (let i = 0; i < 21; i++) {
    const { file, reader } = await seed(f);
    await reader();
    await reader();
    await reader();
    latest = await request(
      api,
      req({
        attachmentId: file.id,
        sector: "Technology",
        fundingStage: "SEED",
        closed: i > 0,
      }),
      201,
    );
    if (i === 19) {
      const [b] = await read();
      assert.equal(b.sampleSizeK, 20);
      assert.equal(b.closedBaseline, null);
    }
  }
  const [before] = await read();
  assert.equal(before.sampleSizeK, 21);
  assert.deepEqual(before.closedBaseline, {
    sampleSizeK: 20,
    medianSlideCount: 3,
    medianDwellSeconds: 5,
    p75DwellSeconds: 5,
    closeRatePct: 100,
  });
  await request(
    alias,
    req({ id: latest.target, version: 1 }, undefined, f.token, "DELETE"),
    200,
  );
  const [after] = await read();
  assert.equal(after.sampleSizeK, 20);
  assert.equal(after.closedBaseline, null);
  const stored = await db.portfolioBenchmarkCohort.findFirstOrThrow({
    where: { teamId },
  });
  assert.equal(stored.status, "PUBLISHED");
  assert.equal(stored.benchmarkMetricsJson.closed, null);
});
