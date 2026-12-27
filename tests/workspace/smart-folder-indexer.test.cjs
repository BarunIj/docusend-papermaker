const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture, request, exercise } = require("./exercise.cjs");
const api = require("../../app/api/v2/docusend_papermaker/smart-folder-indexer/route");
const alias = require("../../app/api/v2/docusend_papermaker/smart-folder-auto-classification-numbered-indexer/route");

const { attach, pdf, save } = require("./source-fixture.cjs");
test("content outranks the filename, manual positions survive correction, moved files invalidate the index", async (t) => {
  const f = await fixture(t),
    { req, teamId, db } = f,
    room = await f.room(),
    roomId = room.id;
  const a = await attach(f, room, "Employment.pdf", [
    await pdf(["Audit balance sheet financial income"]),
  ]);
  await attach(f, room, "Unknown.pdf", [await pdf(["Financial audit budget"])]);
  await attach(f, room, "Empty.pdf", [Buffer.from("not a pdf")]);
  const cmd = { roomId };
  await request(api, req(cmd), 201);
  const id = await exercise(t, f, api, alias, cmd, () =>
    db.smartFolderIndexBatch.count({ where: { teamId } }),
  );
  const read = async () => (await request(api, req(), 200)).reports[0];
  const change = (version, action, data = {}) =>
    req({ id, version, action, ...data }, undefined, f.token, "PATCH");
  const { entries } = await read();
  const file = entries.find((e) => e.file === a.id),
    peer = entries.find((e) => e.name === "Unknown.pdf");
  assert.equal(file.category, 2);
  assert.ok(file.confidence > 85);
  assert.equal(entries.find((e) => e.name === "Empty.pdf").confidence, 0);
  await request(api, change(1, "next"), 409);
  await request(api, change(1, "assign"), 400);
  await request(api, change(1, "assign", { file: a.id, category: 3 }), 200);
  assert.deepEqual(
    (await read()).entries.find((e) => e.file === peer.file),
    peer,
  );
  assert.ok((await read()).entries.find((e) => e.file === a.id).manual);
  await request(api, change(1, "approve"), 409);
  await request(api, change(2, "approve"), 200);
  assert.equal((await read()).status, "APPROVED");
  await request(api, change(3, "assign", { file: a.id, category: 4 }), 409);
  const folder = await db.dataroomFolder.create({
    data: { dataroomId: roomId, path: "/Moved", name: "Moved" },
  });
  await db.dataroomDocument.update({
    where: { id: a.id },
    data: { folderId: folder.id },
  });
  assert.equal((await read()).stale, true);
  await request(api, change(3, "approve"), 409);
  await request(
    api,
    req({ id, version: 3 }, undefined, f.token, "DELETE"),
    200,
  );
  await request(api, req({ roomId: "other" }), 404);
});
test("501 primary PDFs are processed incrementally and retry of a committed chunk cannot advance twice", async (t) => {
  const f = await fixture(t),
    { db, teamId, req } = f,
    roomId = (await f.room()).id;
  const source = await save(f, await pdf(["Trademark and patent"]));
  const ids = Array.from({ length: 501 }, (_, i) => teamId + "-" + i);
  await db.document.createMany({
    data: ids.map((id) => ({
      id,
      ownerId: f.userId,
      teamId,
      name: "File " + id,
      ...source,
      type: "pdf",
    })),
  });
  await db.documentVersion.createMany({
    data: ids.map((documentId) => ({
      documentId,
      ...source,
      type: "pdf",
      versionNumber: 1,
      isPrimary: true,
    })),
  });
  await db.dataroomDocument.createMany({
    data: ids.map((documentId) => ({ documentId, dataroomId: roomId })),
  });
  const { target: id } = await request(api, req({ roomId }), 201);
  const row = () =>
    db.smartFolderIndexBatch.findUniqueOrThrow({ where: { id } });
  let current = await row();
  assert.ok(current.numberedTreeJson.length <= 20);
  const step = () =>
    req(
      { id, version: 1, action: "next" },
      "resume-iteration",
      f.token,
      "PATCH",
    );
  await request(api, step(), 200);
  assert.ok((await request(alias, step(), 200)).replayed);
  current = await row();
  assert.equal(current.version, 2);
  while (current.status === "INDEXING") {
    const old = current;
    await request(
      api,
      req(
        { id, version: current.version, action: "next" },
        undefined,
        f.token,
        "PATCH",
      ),
      200,
    );
    current = await row();
    assert.ok(current.numberedTreeJson.length > old.numberedTreeJson.length);
  }
  assert.equal(current.status, "PENDING_REVIEW");
  assert.equal(new Set(current.numberedTreeJson.map((v) => v.file)).size, 501);
  assert.equal(current.numberedTreeJson.at(-1).position, 501);
});
test("original persistence uses tenant and revision filters", async (t) => {
  const { teamId, userId } = await fixture(t);
  const {
    PrismaSmartFolderIndexerRepository,
  } = require("../../lib/smart-folder-indexer");
  const repo = new PrismaSmartFolderIndexerRepository();
  const data = {
    teamId,
    idempotencyKey: "key",
    dataroomId: "legacy",
    fileCount: 1,
    numberedTreeJson: {},
    processingSecs: 1,
    status: "STAGED",
    version: 1,
    auditChecksum: "a",
    payloadJson: {},
    createdByUserId: userId,
  };
  const { id } = await repo.create(data);
  assert.equal((await repo.list({ ...data, limit: 2 })).length, 1);
  assert.equal((await repo.findByIdempotencyKey(teamId, "key")).id, id);
  assert.equal((await repo.findById(teamId, id)).id, id);
  const update = { ...data, id, expectedVersion: 1, status: "APPLIED" };
  assert.equal((await repo.updateWithOptimisticLock(update)).version, 2);
  assert.equal(await repo.updateWithOptimisticLock(update), null);
  assert.ok(await repo.delete(teamId, id));
});
test("preserve input and authentication failures on original adapters", async (t) => {
  const h = require("../../app/api/v2/docusend_papermaker/smart-folder-indexer/handlers");
  const f = await fixture(t);
  process.env.DOCUSEND_SIGNING_SECRET = process.env.WORKSPACE_EVIDENCE_SECRET;
  await request({ GET: h.handleGet }, f.req(), 200);
  for (const handler of [h.handlePost, h.handlePatch]) {
    for (const body of ["{", "{}"]) {
      const r = await handler(
        new Request("http://localhost", { method: "POST", body }),
      );
      assert.equal(r.status, 400);
    }
  }
  assert.equal((await h.handleDelete(f.req())).status, 400);
  assert.equal(
    (await h.handleGet(new Request("http://localhost"))).status,
    400,
  );
  assert.equal(
    (await h.handleGet(f.req(undefined, undefined, "bad"))).status,
    401,
  );
});
