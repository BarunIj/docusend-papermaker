const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture, request, exercise } = require("./exercise.cjs");
const api = require("../../app/api/v2/docusend_papermaker/ghost-buyer-alert/route");
const alias = require("../../app/api/v2/docusend_papermaker/executive-diligence-digest-ghost-buyer-alert/route");

const { runDueDigests } = require("../../lib/ghost-buyer-alert/operations");
async function recordVisits({ db, teamId, userId }, roomId) {
  const link = await db.link.create({
    data: {
      teamId,
      dataroomId: roomId,
      linkType: "DATAROOM_LINK",
      allowDownload: true,
    },
  });
  const time = Date.now() - 90000;
  async function visit(email, invite = false, disabled = false) {
    const viewer = await db.viewer.create({
      data: {
        teamId,
        verified: true,
        email,
        notificationPreferences: disabled
          ? { dataroom: { [roomId]: { enabled: false } } }
          : {},
      },
    });
    if (invite)
      await db.viewerInvitation.create({
        data: {
          linkId: link.id,
          viewerId: viewer.id,
          invitedBy: userId,
          sentAt: new Date(time - 1000),
        },
      });
    return db.view.create({
      data: {
        teamId,
        dataroomId: roomId,
        linkId: link.id,
        viewerId: viewer.id,
        viewedAt: new Date(time),
        verified: true,
        viewType: "DATAROOM_VIEW",
        downloadedAt: new Date(time + 1000),
      },
    });
  }
  return visit;
}
test("permitted visits, corroboration, opt-outs, corrected evidence and concurrent worker retries", async (t) => {
  const f = await fixture(t),
    { req, db, teamId, userId } = f,
    roomId = (await f.room()).id;
  const visit = await recordVisits(f, roomId);
  await visit("owner@buyer.example", true);
  await visit("observer@buyer.example");
  await visit(f.email);
  await visit("private@other.example", false, true);
  const read = async () => (await request(api, req(), 200)).schedules;
  const count = () => db.ghostBuyerAlert.count({ where: { teamId } });
  const due = () =>
    db.ghostDigestSchedule.updateMany({
      where: { teamId },
      data: { nextRun: new Date(1) },
    });
  await request(api, req({ roomId: "foreign" }), 404);
  await exercise(t, f, api, alias, { roomId }, () =>
    db.ghostDigestSchedule.count({ where: { teamId } }),
  );
  assert.equal((await read())[0].digest, null);
  assert.equal(await count(), 0);
  await visit("second@buyer.example");
  const change = (version, m = "PATCH") =>
    req({ roomId, version }, undefined, f.token, m);
  await request(api, change(1), 200);
  await request(api, change(1), 409);
  assert.deepEqual((await read())[0].digest.review, false);
  const external = await visit("third@another.example");
  await due();
  const then = new Date(Date.now() + 920000);
  const done = await Promise.all([runDueDigests(then), runDueDigests(then)]);
  assert.equal(
    done.reduce((a, b) => a + b),
    1,
  );
  await due();
  await runDueDigests(then);
  assert.equal(await count(), 2);
  const digest = (await read())[0].digest;
  assert.equal(digest.visitors, 4);
  assert.equal(digest.review, true);
  assert.doesNotMatch(JSON.stringify(digest), /@|email|viewerId/);
  await db.view.update({
    where: { id: external.id },
    data: { isArchived: true },
  });
  assert.equal((await read())[0].digest, null);
  await request(api, change(2, "DELETE"), 200);
  assert.equal(await count(), 0);
  assert.deepEqual(await read(), []);
  await request(api, req({ roomId }), 201);
  assert.equal(await count(), 1);
  await due();
  await db.userTeam.update({
    where: { userId_teamId: { teamId, userId } },
    data: { blockedAt: new Date() },
  });
  await runDueDigests();
  assert.equal(await count(), 0);
  assert.equal(
    await db.ghostDigestSchedule.count({ where: { teamId, active: true } }),
    0,
  );
});
test("preserve input and authentication failures on original adapters", async (t) => {
  const h = require("../../app/api/v2/docusend_papermaker/ghost-buyer-alert/handlers");
  const f = await fixture(t);
  process.env.DOCUSEND_SIGNING_SECRET = process.env.WORKSPACE_EVIDENCE_SECRET;
  await request({ GET: h.handleGetGhostBuyerAlert }, f.req(), 200);
  for (const handler of [
    h.handlePostGhostBuyerAlert,
    h.handlePatchGhostBuyerAlert,
  ]) {
    for (const body of ["{", "{}"]) {
      const r = await handler(
        new Request("http://localhost", { method: "POST", body }),
      );
      assert.equal(r.status, 400);
    }
  }
  assert.equal((await h.handleDeleteGhostBuyerAlert(f.req())).status, 400);
  assert.equal(
    (await h.handleGetGhostBuyerAlert(new Request("http://localhost"))).status,
    400,
  );
  assert.equal(
    (await h.handleGetGhostBuyerAlert(f.req(undefined, undefined, "bad")))
      .status,
    401,
  );
});
test("the original public contract also refuses invalid confidence values", () => {
  const {
    createGhostBuyerAlertSchema,
  } = require("../../lib/ghost-buyer-alert");
  assert.equal(
    createGhostBuyerAlertSchema.safeParse({
      teamId: "tenant",
      dataroomId: "r",
      idempotencyKey: "request-key",
      asnConfidence: 1.25,
    }).success,
    false,
  );
});

test("the next run leaves scheduler headroom and a manual refresh replaces stale evidence", async (t) => {
  const f = await fixture(t),
    { db, teamId, req } = f,
    roomId = (await f.room()).id;
  const link = await db.link.create({
    data: { teamId, dataroomId: roomId, linkType: "DATAROOM_LINK" },
  });
  const visit = async (i) => {
    const viewer = await db.viewer.create({
      data: {
        email: "reader" + i + "@investor.invalid",
        teamId,
        verified: true,
      },
    });
    await db.view.create({
      data: {
        linkId: link.id,
        teamId,
        dataroomId: roomId,
        viewerId: viewer.id,
        verified: true,
        viewType: "DATAROOM_VIEW",
        viewedAt: new Date(Date.now() - 90000),
      },
    });
  };
  for (let i = 0; i < 3; i++) await visit(i);
  await request(api, req({ roomId }), 201);
  const read = async () => (await request(api, req(), 200)).schedules[0];
  const first = await read();
  assert.equal(first.digest.visitors, 3);
  assert.ok(Date.parse(first.nextRun) - Date.now() + 60000 < 900000);
  await visit(3);
  assert.equal((await read()).digest, null);
  await request(
    api,
    req({ roomId, version: 1 }, undefined, f.token, "PATCH"),
    200,
  );
  const fresh = await read();
  assert.equal(fresh.digest.visitors, 4);
  if (
    Math.floor(Date.parse(first.digest.asOf) / 600000) ===
    Math.floor(Date.parse(fresh.digest.asOf) / 600000)
  )
    assert.equal(await db.ghostBuyerAlert.count({ where: { teamId } }), 1);
});

test("a failed schedule rolls back without blocking another team", async (t) => {
  const first = await fixture(t);
  const second = await fixture(t);
  const { db } = first;
  const room = await first.room();
  const other = await second.room();
  for (const [f, r] of [
    [first, room],
    [second, other],
  ]) {
    await request(api, f.req({ roomId: r.id }), 201);
    await db.ghostDigestSchedule.updateMany({
      where: { teamId: f.teamId },
      data: { nextRun: new Date(f === first ? 1 : 2) },
    });
  }
  const link = await db.link.create({
    data: {
      teamId: first.teamId,
      dataroomId: room.id,
      linkType: "DATAROOM_LINK",
    },
  });
  const viewer = await db.viewer.create({
    data: { teamId: first.teamId, verified: true, email: "guest@fund.invalid" },
  });
  await db.view.createMany({
    data: Array.from({ length: 2001 }, () => ({
      viewerId: viewer.id,
      linkId: link.id,
      teamId: first.teamId,
      dataroomId: room.id,
      verified: true,
      viewType: "DATAROOM_VIEW",
      viewedAt: new Date(Date.now() - 60000),
    })),
  });
  const now = new Date();
  await assert.rejects(runDueDigests(now), /Failed digest schedules: 1/);
  const find = (teamId) =>
    db.ghostDigestSchedule.findFirstOrThrow({ where: { teamId } });
  assert.equal(+(await find(first.teamId)).nextRun, 1);
  assert.ok((await find(second.teamId)).nextRun > now);
  await db.view.deleteMany({ where: { teamId: first.teamId } });
  assert.equal(await runDueDigests(now), 1);
});

test("opt-in mail rechecks verified ownership, deduplicates a retry and honors revocation", async (t) => {
  const f = await fixture(t);
  const { db, req, teamId, userId } = f;
  const roomId = (await f.room()).id;
  const visit = await recordVisits(f, roomId);
  await visit("owner@buyer.example", true);
  await visit("reader@another.example");
  await visit("reader@second.example");
  const env = ["GHOST_ALERT_RESEND_KEY", "GHOST_ALERT_FROM"];
  for (const key of env) {
    const original = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    return calls.length === 1
      ? new Response(null, { status: 503 })
      : Response.json({ id: "accepted-1" });
  });
  const subscribe = () => req({ roomId, email: true });
  const due = () =>
    db.ghostDigestSchedule.updateMany({
      where: { teamId },
      data: { nextRun: new Date(1) },
    });
  assert.equal(
    (await request(api, subscribe(), 409)).error.code,
    "MAIL_DISABLED",
  );
  process.env.GHOST_ALERT_RESEND_KEY = "mock-only";
  process.env.GHOST_ALERT_FROM = "alerts@example.test";
  assert.equal(
    (await request(api, subscribe(), 409)).error.code,
    "VERIFIED_EMAIL_REQUIRED",
  );
  await db.user.update({
    where: { id: userId },
    data: { emailVerified: new Date() },
  });
  await request(alias, subscribe(), 201);
  assert.equal(
    (await request(api, req(), 200)).schedules[0].emailEnabled,
    true,
  );
  assert.equal(calls.length, 0);
  await due();
  const before = Date.now();
  await assert.rejects(runDueDigests(), /Failed digest schedules/);
  const retry = await db.ghostDigestSchedule.findFirstOrThrow({
    where: { teamId },
  });
  assert.ok(
    +retry.nextRun >= before + 60000 && +retry.nextRun <= Date.now() + 60000,
  );
  assert.equal(await db.ghostAlertMailReceipt.count({ where: { teamId } }), 0);
  await due();
  await Promise.all([runDueDigests(), runDueDigests()]);
  await due();
  await runDueDigests();
  assert.equal(calls.length, 2);
  const receipt = await db.ghostAlertMailReceipt.findFirstOrThrow({
    where: { teamId },
  });
  assert.equal(receipt.providerId, "accepted-1");
  for (const { url, options } of calls) {
    assert.equal(url, "https://api.resend.com/emails");
    assert.equal(options.headers["Idempotency-Key"], receipt.id);
    assert.deepEqual(JSON.parse(options.body).to, [f.email]);
    assert.doesNotMatch(
      options.body,
      /buyer\.example|another\.example|second\.example/,
    );
    assert.ok(!options.body.includes(roomId));
  }
  await visit("new@fourth.example");
  await db.user.update({
    where: { id: userId },
    data: { email: "changed-" + f.email },
  });
  await due();
  await runDueDigests();
  assert.equal(calls.length, 2);
  await db.user.update({ where: { id: userId }, data: { email: f.email } });
  await request(
    api,
    req({ roomId, version: 1 }, undefined, f.token, "DELETE"),
    200,
  );
  assert.equal(
    (await db.ghostDigestSchedule.findFirstOrThrow({ where: { teamId } }))
      .emailConsent,
    null,
  );
  await request(api, req({ roomId }), 201);
  await due();
  await runDueDigests();
  assert.equal(calls.length, 2);
});

test("authenticated network evidence suppresses VPNs, shared clients and stale or modified records", async (t) => {
  const {
    captureNetworkEvidence,
  } = require("../../lib/ghost-buyer-alert/network");
  const f = await fixture(t),
    { db, teamId, req } = f,
    roomId = (await f.room()).id;
  const visit = await recordVisits(f, roomId);
  const keys = ["GHOST_ALERT_NETWORK_TEAMS", "GHOST_ALERT_ASN_RANGES"];
  for (const key of keys) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  process.env.GHOST_ALERT_NETWORK_TEAMS = teamId;
  const ranges = [
    { cidr: "192.0.2.0/24", asn: 64501, confidence: 0.91, vpn: false },
    { cidr: "192.0.2.10/32", asn: 64501, confidence: 1, vpn: true },
    { cidr: "203.0.113.0/24", asn: 64502, confidence: 0.74, vpn: false },
    { cidr: "2001:db8::/32", asn: 64503, confidence: 0.75, vpn: false },
  ];
  process.env.GHOST_ALERT_ASN_RANGES = JSON.stringify(ranges);
  const record = async (view, ip, agent, headers = {}, team = teamId) =>
    captureNetworkEvidence(
      {
        viewId: view.id,
        teamId: team,
        dataroomId: roomId,
        linkId: view.linkId,
      },
      ip,
      agent,
      new Headers(headers),
    );
  await visit("invite@investor.example", true);
  const one = await visit("first@one.example");
  const two = await visit("second@two.example");
  const vpn = await visit("vpn@tunnel.example");
  const weak = await visit("unknown@weak.example");
  await record(one, "192.0.2.1", "Browser A", {}, "unrelated");
  await record(one, "192.0.2.1", "Browser A", { dnt: "1" });
  await record(one, "192.0.2.1", "Browser A", { "sec-gpc": "1" });
  await record(one, "broken", "Browser A");
  await record(one, "198.51.100.1", "Browser A");
  assert.equal(await db.ghostNetworkEvidence.count({ where: { teamId } }), 0);
  await record(one, "192.0.2.1", "Browser A");
  await record(two, "192.0.2.2", "Browser A");
  await record(vpn, "192.0.2.10", "Browser B");
  await record(weak, "203.0.113.2", "Browser C");
  const read = async () => (await request(api, req(), 200)).schedules[0].digest;
  await request(api, req({ roomId }), 201);
  assert.equal((await read()).review, false);
  const opted = await visit("hidden@hidden.example", false, true);
  await record(opted, "2001:db8::2", "Browser D");
  assert.equal(await db.ghostNetworkEvidence.count({ where: { teamId } }), 4);
  const last = await visit("outside@outside.example");
  await record(last, "2001:db8::1", "Browser B");
  await record(last, "192.0.2.10", "Browser C");
  const where = { viewId: last.id };
  const fact = await db.ghostNetworkEvidence.findUniqueOrThrow({ where });
  assert.equal(fact.confidence, 0.75);
  assert.doesNotMatch(JSON.stringify(fact), /2001:db8|Browser B|outside@/);
  await db.ghostDigestSchedule.updateMany({
    where: { teamId },
    data: { nextRun: new Date(1) },
  });
  const now = new Date(Date.now() + 10 * 60000);
  await runDueDigests(now);
  const digest = await read();
  assert.equal(digest.review, true);
  assert.equal(digest.networkCorroborated, true);
  assert.doesNotMatch(
    JSON.stringify(digest),
    /addressTag|agentTag|networkTag|64503/,
  );
  const row = await db.ghostBuyerAlert.findFirstOrThrow({
    where: { teamId, status: "REVIEW" },
  });
  assert.equal(row.asnConfidence, 0.75);
  assert.ok(row.alertLatencyMin >= 10 && row.alertLatencyMin < 15);
  await db.ghostNetworkEvidence.update({ where, data: { confidence: 1 } });
  assert.equal((await request(api, req(), 409)).error.code, "EVIDENCE_CHANGED");
  await db.ghostNetworkEvidence.update({ where, data: { confidence: 0.75 } });
  await db.view.update({ where: { id: last.id }, data: { isArchived: true } });
  assert.equal(await read(), null);
  await runDueDigests(new Date(Date.now() + 86400000));
  assert.equal(await db.ghostNetworkEvidence.count({ where: { teamId } }), 0);
});

test("consumer mailboxes count as readers but cannot establish an organization pair", async (t) => {
  const f = await fixture(t);
  const roomId = (await f.room()).id;
  const visit = await recordVisits(f, roomId);
  await visit("invited@fund.example", true);
  await visit("guest@Gmail.com");
  await visit("guest@outlook.com");
  await visit("guest@alpha.example");
  await request(api, f.req({ roomId }), 201);
  const digest = (await request(alias, f.req(), 200)).schedules[0].digest;
  assert.equal(digest.visitors, 4);
  assert.equal(digest.review, false);
  assert.equal(
    await f.db.ghostBuyerAlert.count({
      where: { teamId: f.teamId, status: "REVIEW" },
    }),
    0,
  );
});

test("single and bulk document downloads must match the verified room visit and current attachment", async (t) => {
  const f = await fixture(t);
  const { db, teamId, req } = f;
  const room = await f.room();
  const { attach, pdf } = require("./source-fixture.cjs");
  const file = await attach(f, room, "Terms.pdf", [await pdf(["Terms"])]);
  const roomId = room.id;
  const visit = await recordVisits(f, roomId);
  const invited = await visit("invited@fund.example", true);
  const first = await visit("reader@alpha.example");
  const second = await visit("reader@beta.example");
  // The actual download handlers write DOCUMENT_VIEW rows, leaving the room visit untouched.
  await db.view.updateMany({ where: { teamId }, data: { downloadedAt: null } });
  const download = (parent, fields) =>
    db.view.create({
      data: {
        teamId,
        dataroomId: roomId,
        linkId: parent.linkId,
        dataroomViewId: parent.id,
        viewerId: parent.viewerId,
        viewType: "DOCUMENT_VIEW",
        documentId: file.documentId,
        verified: true,
        downloadType: "SINGLE",
        downloadedAt: new Date(Date.now() - 5000),
        ...fields,
      },
    });
  await download(first);
  await download(second, { viewerId: invited.viewerId });
  await download(second, { verified: false });
  await download(second, { isArchived: true });
  await download(second, { downloadedAt: new Date(+second.viewedAt - 1) });
  const another = await db.link.create({
    data: {
      teamId,
      dataroomId: roomId,
      linkType: "DATAROOM_LINK",
      allowDownload: true,
    },
  });
  await download(second, { linkId: another.id });
  await request(api, req({ roomId }), 201);
  const digest = async () =>
    (await request(alias, req(), 200)).schedules[0].digest;
  assert.equal((await digest()).review, false);
  const bulk = await download(second, { downloadType: "BULK" });
  await db.ghostDigestSchedule.updateMany({
    where: { teamId },
    data: { nextRun: new Date(1) },
  });
  await runDueDigests();
  assert.equal((await digest()).review, true);
  assert.equal((await digest()).visits, 3);
  await db.view.update({ where: { id: bulk.id }, data: { isArchived: true } });
  assert.equal(await digest(), null);
  await db.view.update({ where: { id: bulk.id }, data: { isArchived: false } });
  assert.equal((await digest()).review, true);
  await db.dataroomDocument.delete({ where: { id: file.id } });
  assert.equal(await digest(), null);
});

test("network capture skips expired and denied links before writing any tags", async (t) => {
  const f = await fixture(t);
  const { db, teamId } = f;
  const dataroomId = (await f.room()).id;
  const visit = await recordVisits(f, dataroomId);
  const { id: viewId, linkId } = await visit("reader@alpha.example");
  const {
    captureNetworkEvidence,
  } = require("../../lib/ghost-buyer-alert/network");
  for (const key of ["GHOST_ALERT_NETWORK_TEAMS", "GHOST_ALERT_ASN_RANGES"]) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  process.env.GHOST_ALERT_NETWORK_TEAMS = teamId;
  process.env.GHOST_ALERT_ASN_RANGES = JSON.stringify([
    { cidr: "192.0.2.0/24", asn: 64501, confidence: 0.91, vpn: false },
  ]);
  const capture = async (data) => {
    await db.link.update({ where: { id: linkId }, data });
    await captureNetworkEvidence(
      { teamId, dataroomId, linkId, viewId },
      "192.0.2.7",
      "Test client",
      new Headers(),
    );
    return db.ghostNetworkEvidence.count({ where: { teamId } });
  };
  assert.equal(await capture({ expiresAt: new Date(1) }), 0);
  assert.equal(
    await capture({ expiresAt: null, denyList: ["@alpha.example"] }),
    0,
  );
  assert.equal(
    await capture({ denyList: [], allowList: ["@beta.example"] }),
    0,
  );
  assert.equal(await capture({ allowList: ["@alpha.example"] }), 1);
});
