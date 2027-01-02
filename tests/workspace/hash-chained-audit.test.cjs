const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { fixture } = require("./fixtures.cjs");
const api = require("../../app/api/v2/docusend_papermaker/hash-chained-audit/route");
const alias = require("../../app/api/v2/docusend_papermaker/immutable-hash-chained-audit-trail-court-export/route");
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
const makeView = async (f) => {
  const room = await f.room();
  const link = await f.db.link.create({
    data: {
      teamId: f.teamId,
      ownerId: f.userId,
      dataroomId: room.id,
      linkType: "DATAROOM_LINK",
      allowList: [],
      denyList: [],
    },
  });
  return f.db.view.create({
    data: {
      teamId: f.teamId,
      dataroomId: room.id,
      linkId: link.id,
      viewType: "DATAROOM_VIEW",
      viewerEmail: "hidden@example.invalid",
      verified: true,
    },
  });
};
test("seal authentic visit evidence once, serialize appends, verify key rotation and retained checkpoints", async (t) => {
  process.env.AUDIT_KEY_V1 = randomUUID();
  process.env.AUDIT_CURRENT_KEY = "V1";
  const f = await fixture(t),
    { req, db, teamId } = f;
  const first = await makeView(f),
    second = await makeView(f);
  const foreign = await makeView(await fixture(t));
  await call(req({ viewId: foreign.id }), 404);
  const key = randomUUID();
  const [a, b] = await Promise.all([
    call(req({ viewId: first.id }, key), 201),
    call(req({ viewId: second.id }), 201),
  ]);
  assert.deepEqual([a.revision, b.revision].sort(), [1, 2]);
  assert.ok((await call(req({ viewId: first.id }, key), 200)).replayed);
  await call(req({ viewId: first.id }), 409);
  const data = await call(req(), 200, alias);
  assert.equal(data.entries.length, 2);
  assert.equal(data.entries[1].previousHash, data.entries[0].entryHash);
  assert.doesNotMatch(JSON.stringify(data), /hidden@example.invalid/);
  const query = (value) =>
    req(undefined, undefined, f.token, "GET", "&checkpoint=" + value);
  await call(query("3." + "0".repeat(64)), 409);
  await call(query("bad"), 400);
  await call(req({}, undefined, f.token, "DELETE"), 405);
  await call(req({}, undefined, f.token, "PATCH"), 405);
  process.env.AUDIT_CURRENT_KEY = "V2";
  const third = await makeView(f);
  await call(req({ viewId: third.id }), 503);
  assert.equal(await db.hashChainedAuditEntry.count({ where: { teamId } }), 2);
  process.env.AUDIT_KEY_V2 = randomUUID();
  await call(req({ viewId: third.id }), 201);
  assert.equal((await call(query(data.checkpoint), 200)).verified, true);
  const previous = process.env.AUDIT_KEY_V1;
  process.env.AUDIT_KEY_V1 = randomUUID();
  await call(req(), 409);
  process.env.AUDIT_KEY_V1 = previous;
  await assert.rejects(
    db.hashChainedAuditEntry.updateMany({
      where: { teamId },
      data: { status: "DEGRADED" },
    }),
    /AUDIT_APPEND_ONLY/,
  );
  await assert.rejects(
    db.hashChainedAuditEntry.deleteMany({ where: { teamId } }),
    /AUDIT_APPEND_ONLY/,
  );
  assert.equal((await call(req(), 200)).entries.length, 3);
});
test("pre-sequence repository records stay separate from signed exports", async (t) => {
  const f = await fixture(t),
    room = await f.room();
  const {
    PrismaHashChainedAuditRepository,
  } = require("../../lib/hash-chained-audit/repository");
  const repo = new PrismaHashChainedAuditRepository();
  const { teamId, userId } = f;
  const idempotencyKey = randomUUID();
  const row = await repo.create({
    teamId,
    idempotencyKey,
    dataroomId: room.id,
    previousHash: "legacy",
    entryHash: "entry",
    merkleRoot: "root",
    status: "ANCHORED",
    version: 1,
    auditChecksum: "old",
    payloadJson: { archived: true },
    createdByUserId: userId,
  });
  assert.equal(
    (await repo.findByIdempotencyKey(teamId, idempotencyKey)).id,
    row.id,
  );
  assert.equal(await repo.findById(row.id, "other"), null);
  assert.equal(
    (await repo.listByTeam({ teamId, dataroomId: room.id, status: "ANCHORED" }))
      .length,
    1,
  );
  assert.equal(
    (await repo.listByDataroomChronological(teamId, room.id)).length,
    1,
  );
  assert.equal((await call(f.req(), 200)).entries.length, 0);
  const edit = {
    id: row.id,
    teamId,
    expectedVersion: 1,
    status: "EXPORTED",
    auditChecksum: "new",
  };
  assert.equal((await repo.updateStatusOptimistic(edit)).version, 2);
  assert.equal(await repo.updateStatusOptimistic(edit), null);
  assert.equal(await repo.deleteById(row.id, teamId), true);
});
