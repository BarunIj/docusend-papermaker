const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture, request, exercise } = require("./exercise.cjs");
const api = require("../../app/api/v2/docusend_papermaker/ghost-buyer-alert/route");
const alias = require("../../app/api/v2/docusend_papermaker/executive-diligence-digest-ghost-buyer-alert/route");

const { runDueDigests } = require("../../lib/ghost-buyer-alert/operations");
test("permitted visits, corroboration, opt-outs, corrected evidence and concurrent worker retries", async (t) => {
  const f = await fixture(t),
    { req, db, teamId, userId } = f,
    roomId = (await f.room()).id;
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
