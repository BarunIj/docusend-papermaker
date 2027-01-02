const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { fixture } = require("./fixtures.cjs");
const api = require("../../app/api/v2/docusend_papermaker/dual-custody-release/route");
const alias = require("../../app/api/v2/docusend_papermaker/dual-custody-two-key-release-approval/route");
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
async function seed(f) {
  const room = await f.room(),
    db = f.db;
  const folder = await db.dataroomFolder.create({
    data: { dataroomId: room.id, path: "/review", name: "Review" },
  });
  const group = await db.viewerGroup.create({
    data: { name: "Buyer", domains: [], teamId: f.teamId, dataroomId: room.id },
  });
  const doc = await db.document.create({
    data: {
      teamId: f.teamId,
      ownerId: f.userId,
      type: "pdf",
      file: "sample.pdf",
      name: "Sample",
      versions: {
        create: {
          versionNumber: 1,
          type: "pdf",
          file: "sample.pdf",
          isPrimary: true,
        },
      },
    },
    include: { versions: true },
  });
  const dd = await db.dataroomDocument.create({
    data: { dataroomId: room.id, folderId: folder.id, documentId: doc.id },
  });
  const command = { folderId: folder.id, groupId: group.id };
  const grants = () =>
    db.viewerGroupAccessControls.findMany({
      where: { groupId: group.id, canView: true },
    });
  return { room, folder, doc, dd, group, command, grants };
}
process.env.DUAL_CUSTODY_RELEASE_SECRET = randomUUID();
test("two independent live decisions release once and only the reviewed files stay visible", async (t) => {
  const f = await fixture(t),
    { command, doc, dd, grants } = await seed(f);
  const first = await f.person("MANAGER"),
    second = await f.person();
  const key = randomUUID();
  const { target: id } = await call(f.req(command, key), 201, alias);
  assert.equal((await call(f.req(command, key), 200)).target, id);
  const vote = (actor, version, k) =>
    f.req({ id, version, decision: "APPROVE" }, k, actor.token, "PATCH");
  await call(vote(f, 1), 403);
  await call(vote(first, 1), 200);
  await call(vote(first, 2), 403);
  assert.deepEqual(await grants(), []);
  const where = { userId_teamId: { userId: first.userId, teamId: f.teamId } };
  await f.db.userTeam.update({ where, data: { blockedAt: new Date() } });
  await call(vote(second, 2), 403);
  await f.db.userTeam.update({ where, data: { blockedAt: null } });
  const keys = [randomUUID(), randomUUID()];
  const races = await Promise.all(
    keys.map((k) => api.PATCH(vote(second, 2, k))),
  );
  const codes = races.map((a) => a.status);
  assert.deepEqual([...codes].sort(), [200, 409]);
  assert.equal(
    (await call(vote(second, 2, keys[codes.indexOf(200)]), 200)).replayed,
    true,
  );
  const rows = await grants();
  assert.deepEqual(
    rows.map((r) => r.itemId).sort(),
    [dd.id, command.folderId].sort(),
  );
  assert.ok(rows.every((r) => !r.canDownload && r.dualReleaseId === id));
  const status = async () => (await call(f.req(), 200)).requests[0].status;
  assert.equal(await status(), "RELEASED");
  await f.db.documentVersion.update({
    where: { id: doc.versions[0].id },
    data: { file: "changed" },
  });
  assert.deepEqual(await grants(), []);
  assert.equal(await status(), "WITHDRAWN");
  await call(f.req({ id }, undefined, f.token, "DELETE"), 405);
});
test("review changes, stale signatures, withdrawn approvals and replayed rejections cannot grant access", async (t) => {
  const f = await fixture(t),
    { command, doc, room, group, grants } = await seed(f),
    actor = await f.person();
  const other = await f.room();
  const foreign = await f.db.viewerGroup.create({
    data: {
      teamId: f.teamId,
      dataroomId: other.id,
      domains: [],
      name: "Other",
    },
  });
  await call(f.req({ ...command, groupId: foreign.id }), 404);
  await call(f.req({ ...command, folderId: "absent" }), 404);
  await call(f.req({ ...command, requiredQuorum: 1 }), 400);
  const { target: id } = await call(f.req(command), 201);
  const vote = (decision = "APPROVE") =>
    f.req({ id, decision, version: 1 }, undefined, actor.token, "PATCH");
  await f.db.documentVersion.update({
    where: { id: doc.versions[0].id },
    data: { file: "replaced" },
  });
  await call(vote(), 409);
  await call(vote("REJECT"), 200);
  await call(vote(), 409);
  const data = await call(f.req(), 200);
  assert.equal(data.requests[0].status, "REJECTED");
  assert.equal(data.folders.length, 1);
  assert.equal(data.groups.length, 2);
  const r = await call(f.req(command), 201);
  await f.db.dualCustodyRelease.update({
    where: { id: r.target },
    data: { auditChecksum: "0".repeat(64) },
  });
  await call(
    f.req(
      { id: r.target, decision: "APPROVE", version: 1 },
      undefined,
      actor.token,
      "PATCH",
    ),
    409,
  );
  await f.db.documentVersion.update({
    where: { id: doc.versions[0].id },
    data: { isPrimary: false },
  });
  await call(f.req(command), 409);
  await f.db.viewerGroup.update({
    where: { id: group.id },
    data: { allowAll: true },
  });
  await call(f.req(command), 404);
  await f.db.dataroom.update({
    where: { id: room.id },
    data: { isFrozen: true },
  });
  await call(f.req(command), 404);
  assert.deepEqual(await grants(), []);
});
test("a new nested folder revokes this release and preserves unrelated access", async (t) => {
  const f = await fixture(t),
    { room, command, grants } = await seed(f),
    first = await f.person(),
    second = await f.person();
  const { target: id } = await call(f.req(command), 201);
  for (const [i, person] of [first, second].entries())
    await call(
      f.req(
        { id, decision: "APPROVE", version: i + 1 },
        undefined,
        person.token,
        "PATCH",
      ),
      200,
    );
  await call(f.req(command), 409);
  await f.db.viewerGroupAccessControls.create({
    data: {
      groupId: command.groupId,
      itemId: "other",
      itemType: "DATAROOM_DOCUMENT",
      canView: true,
    },
  });
  await f.db.dataroomFolder.create({
    data: {
      parentId: command.folderId,
      dataroomId: room.id,
      path: "/review/child",
      name: "Child",
    },
  });
  assert.deepEqual(
    (await grants()).map((g) => g.itemId),
    ["other"],
  );
});
test("legacy storage adapter isolates keys and handles stale decisions", async (t) => {
  const f = await fixture(t);
  const {
      PrismaDualCustodyReleaseRepository: Repo,
    } = require("../../lib/dual-custody-release"),
    repo = new Repo();
  const teamId = f.teamId,
    folderId = randomUUID(),
    idempotencyKey = randomUUID();
  const created = await repo.create({
    teamId,
    folderId,
    idempotencyKey,
    createdByUserId: f.userId,
    approvalsJson: [],
    requiredQuorum: 2,
    version: 1,
    status: "PENDING",
    payloadJson: {},
    auditChecksum: "old",
  });
  const { id } = created;
  assert.equal(
    (await repo.findByIdempotencyKey(teamId, idempotencyKey)).id,
    id,
  );
  assert.equal(await repo.findByIdempotencyKey(teamId, "absent"), null);
  assert.equal(await repo.findById(id, "absent"), null);
  assert.equal((await repo.findById(id, teamId)).id, id);
  assert.equal(
    (await repo.list({ teamId, folderId, status: "PENDING", limit: 5 })).length,
    1,
  );
  assert.equal((await repo.list({ teamId, limit: 5 })).length, 1);
  const patch = {
    ...created,
    expectedVersion: 1,
    version: 2,
    approvalsJson: [],
    status: "REJECTED",
    payloadJson: {},
    auditChecksum: "new",
  };
  assert.equal((await repo.updateWithVersion(patch)).version, 2);
  assert.equal(await repo.updateWithVersion(patch), null);
  assert.equal(await repo.delete(id, teamId), true);
  assert.equal(await repo.delete(id, teamId), false);
  const old = require("../../app/api/v2/docusend_papermaker/dual-custody-release/handlers");
  for (const fn of [old.handlePost, old.handlePatch, old.handleDelete]) {
    assert.equal(
      (
        await fn(
          new Request("http://localhost/x", { method: "POST", body: "{" }),
        )
      ).status,
      400,
    );
    assert.equal((await fn(f.req({}))).status, 400);
  }
  assert.equal(
    (await old.handleGet(new Request("http://localhost/"))).status,
    400,
  );
});
test("a failed second grant rolls back the folder grant and leaves the same key retryable", async (t) => {
  const f = await fixture(t),
    { command, dd, grants } = await seed(f),
    a = await f.person(),
    b = await f.person();
  const key = randomUUID();
  const { target: id } = await call(f.req(command, key), 201);
  await call(f.req({ ...command, groupId: "different" }, key), 409);
  await call(
    f.req({ id, decision: "APPROVE", version: 1 }, undefined, a.token, "PATCH"),
    200,
  );
  const retryKey = randomUUID(),
    vote = () =>
      f.req(
        { id, decision: "APPROVE", version: 2 },
        retryKey,
        b.token,
        "PATCH",
      );
  const reject = await f.db.viewerGroupAccessControls.create({
    data: {
      groupId: command.groupId,
      itemId: dd.id,
      itemType: "DATAROOM_DOCUMENT",
      canView: false,
    },
  });
  await f.db
    .$executeRaw`CREATE FUNCTION f59_test_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'interrupted'; END $$`;
  try {
    await f.db
      .$executeRaw`CREATE TRIGGER f59_test_retry BEFORE UPDATE ON "ViewerGroupAccessControls" FOR EACH ROW WHEN (NEW."dualReleaseId" IS NOT NULL) EXECUTE FUNCTION f59_test_failure()`;
    await call(vote(), 503);
    assert.deepEqual(await grants(), []);
    assert.equal((await call(f.req(), 200)).requests[0].version, 2);
  } finally {
    await f.db.$executeRaw`DROP FUNCTION f59_test_failure() CASCADE`;
  }
  await call(vote(), 200);
  assert.ok((await grants()).some((r) => r.id === reject.id));
});

test("changes to room clearance apply to request lists, new votes and earlier approvers", async (t) => {
  const tiers = require("../../app/api/v2/docusend_papermaker/multi-tier-virtual-data-rooms-vdr/route");
  process.env.VDR_AUDIT_HMAC_SECRET = randomUUID();
  const f = await fixture(t);
  const { command, room, grants } = await seed(f);
  const manager = await f.person("MANAGER"),
    other = await f.person();
  const { target: roomId } = await call(
    f.req({ dataroomId: room.id, tierLevel: "TIER_2" }),
    201,
    tiers,
  );
  const { target: id } = await call(f.req(command), 201);
  const vote = (actor, version, decision = "APPROVE") =>
    f.req({ id, version, decision }, undefined, actor.token, "PATCH");
  await call(vote(manager, 1), 200);
  const list = () =>
    call(f.req(undefined, undefined, manager.token), 200, alias);
  assert.equal((await list()).requests.length, 1);
  await call(
    f.req(
      { roomId, expectedVersion: 1, tierLevel: "TIER_3" },
      undefined,
      f.token,
      "PATCH",
    ),
    200,
    tiers,
  );
  const hidden = await list();
  assert.deepEqual(hidden.folders, []);
  assert.deepEqual(hidden.groups, []);
  assert.deepEqual(hidden.requests, []);
  await call(f.req(command, undefined, manager.token), 404);
  await call(vote(manager, 2, "REJECT"), 404, alias);
  await call(vote(other, 2), 403);
  assert.deepEqual(await grants(), []);
  assert.equal(
    (await f.db.dualCustodyRelease.findUniqueOrThrow({ where: { id } }))
      .version,
    2,
  );
  await call(
    f.req(
      { roomId, expectedVersion: 2, tierLevel: "TIER_2" },
      undefined,
      f.token,
      "PATCH",
    ),
    200,
    tiers,
  );
  await call(vote(other, 2), 200);
  assert.equal((await grants()).length, 2);
});
