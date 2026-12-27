const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture, request, exercise } = require("./exercise.cjs");
const api = require("../../app/api/v2/docusend_papermaker/granular-rebac/route");
const alias = require("../../app/api/v2/docusend_papermaker/granular-folder-file-rebac-r22/route");

test("managed permissions reach the viewer and parent denial, moved items, loops and stale tokens fail closed", async (t) => {
  const f = await fixture(t),
    { db, teamId, req } = f,
    room = await f.room(),
    dataroomId = room.id;
  const { id: groupId } = await db.viewerGroup.create({
    data: { name: "Bid", teamId, dataroomId },
  });
  const folder = await db.dataroomFolder.create({
    data: { dataroomId, name: "Terms", path: "/Terms" },
  });
  const doc = await db.document.create({
    data: { name: "Offer", file: "a", ownerId: f.userId, type: "pdf", teamId },
  });
  const file = await db.dataroomDocument.create({
    data: { dataroomId, documentId: doc.id, folderId: folder.id },
  });
  const read = async () => await request(api, req(), 200);
  const command = async (relation, resourceId = folder.id) => ({
    relation,
    resourceId,
    groupId,
    token: (await read()).token,
  });
  const controls = () =>
    db.viewerGroupAccessControls.findMany({ where: { groupId } });
  const cmd = await command("VIEW");
  await request(api, req({ ...cmd, groupId: "foreign" }), 404);
  const id = await exercise(t, f, api, alias, cmd, controls);
  assert.equal((await controls()).length, 2);
  await request(api, req({ ...cmd, relation: "DOWNLOAD" }), 409);
  const change = async (version, relation) =>
    req(
      { ...(await command(relation)), id, version },
      undefined,
      f.token,
      "PATCH",
    );
  await request(api, await change(1, "DENY"), 200);
  assert.equal((await controls()).length, 0);
  assert.equal(
    (await request(api, req(await command("VIEW", file.id)), 409)).error.code,
    "ANCESTOR_DENIED",
  );
  await request(api, await change(1, "VIEW"), 409);
  await request(api, await change(2, "DOWNLOAD"), 200);
  assert.ok((await controls()).find((r) => r.itemId === file.id).canDownload);
  await db.dataroomDocument.update({
    where: { id: file.id },
    data: { folderId: null },
  });
  assert.deepEqual(await controls(), []);
  assert.ok((await read()).stale);
  await request(api, await change(3, "VIEW"), 409);
  await request(
    api,
    req(
      { id, version: 3, groupId, token: (await read()).token },
      undefined,
      f.token,
      "DELETE",
    ),
    200,
  );
  assert.deepEqual((await read()).rules, []);
  await db.viewerGroupAccessControls.create({
    data: { groupId, itemId: file.id, itemType: "DATAROOM_DOCUMENT" },
  });
  await request(api, req(await command("VIEW")), 409);
  assert.equal((await controls()).length, 1);
  await db.dataroomFolder.update({
    where: { id: folder.id },
    data: { parentId: folder.id },
  });
  await request(api, req(), 409);
  await db.dataroomFolder.update({
    where: { id: folder.id },
    data: { parentId: null },
  });
});
test("compatibility verifier and compound filters on the original policy adapter", async (t) => {
  const { teamId, userId, db } = await fixture(t);
  const lib = require("../../lib/granular-rebac");
  const repo = new lib.PrismaGranularRebacRepository();
  const data = {
    teamId,
    resourceId: "file",
    principalId: "group",
    resourceType: "FILE",
    relation: "VIEWER",
    permissionMask: 1,
    status: "ACTIVE",
    version: 1,
    idempotencyKey: "one",
    createdByUserId: userId,
    payloadJson: { a: [1, null] },
  };
  process.env.DOCUSEND_REBAC_SIGNING_SECRET =
    process.env.WORKSPACE_EVIDENCE_SECRET;
  const checksum = lib.computePolicyAuditChecksum(data);
  assert.ok(lib.verifyPolicyAuditChecksum(data, checksum));
  assert.ok(!lib.verifyPolicyAuditChecksum(data, "bad"));
  assert.ok(!lib.verifyPolicyAuditChecksum(data, null));
  const { id } = await repo.create({ ...data, auditChecksum: checksum });
  assert.equal((await repo.list({ ...data, id })).length, 1);
  assert.equal((await repo.findByIdempotencyKey(teamId, "one")).id, id);
  assert.equal(
    (await repo.findForEvaluation({ ...data, parentFolderId: "folder" }))
      .length,
    1,
  );
  assert.equal(await repo.delete(teamId, id, 0), null);
  assert.ok(await repo.delete(teamId, id, 1));
  assert.equal(await db.granularRebacPolicy.count({ where: { teamId } }), 0);
});
