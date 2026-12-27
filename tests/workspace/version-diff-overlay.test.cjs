const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture, request, exercise } = require("./exercise.cjs");
const api = require("../../app/api/v2/docusend_papermaker/version-diff-overlay/route");
const alias = require("../../app/api/v2/docusend_papermaker/redline-version-diff-visual-overlay/route");

const { pdf, attach, save } = require("./source-fixture.cjs");
test("real revisions, changed pixels, moved text, dropped pages, stale versions and loss of permission", async (t) => {
  require("../../lib/version-diff-overlay");
  const f = await fixture(t),
    { db, teamId, req } = f,
    room = await f.room();
  const a = await pdf(["Revenue", "Appendix"]),
    b = await pdf([["Revenue", 220]]);
  const file = await attach(f, room, "Offer", [
    a,
    b,
    b,
    Buffer.from("not a PDF"),
    await pdf(["Margin"]),
  ]);
  const cmd = { attachmentId: file.id, fromVersion: 1, toVersion: 2 };
  const read = async () => (await request(alias, req(), 200)).reports;
  const count = () => db.versionDiffOverlay.count({ where: { teamId } });
  await request(api, req({ ...cmd, toVersion: 1 }), 400);
  await request(api, req({ ...cmd, toVersion: 9 }), 404);
  await request(api, req({ ...cmd, toVersion: 4 }), 422);
  const id = await exercise(t, f, api, alias, cmd, count);
  const [one] = await read();
  assert.equal(one.pages[0].right.lines[0].kind, "Moved");
  assert.ok(one.pages[0].bounds && one.pages[0].changedPixels > 0);
  assert.equal(one.pages[1].status, "Page removed");
  assert.match(one.pages[0].left.image, /^data:image\/png/);
  const change = (version, method = "PATCH") =>
    req({ id, version }, undefined, f.token, method);
  await request(api, change(1), 200);
  await request(api, change(1), 409);
  await request(api, req({ ...cmd, fromVersion: 2, toVersion: 3 }), 201);
  assert.equal((await read())[0].pages[0].status, "Identical");
  await request(api, req({ ...cmd, toVersion: 5 }), 201);
  assert.equal((await read())[0].pages[0].right.lines[0].kind, "Added");
  await db.dataroom.update({
    where: { id: room.id },
    data: { isFrozen: true },
  });
  assert.deepEqual(await read(), []);
  await request(api, req(cmd), 404);
  await db.dataroom.update({
    where: { id: room.id },
    data: { isFrozen: false },
  });
  await db.documentVersion.update({
    where: { id: file.doc.versions[0].id },
    data: await save(f, b),
  });
  const changed = (await read())[0];
  assert.ok(changed.stale);
  assert.deepEqual(changed.pages, []);
  await request(
    api,
    req({ id: changed.id, version: 1 }, undefined, f.token, "PATCH"),
    409,
  );
  await request(api, change(2, "DELETE"), 200);
  assert.equal((await read()).length, 2);
});
test("storage boundary rejects unrelated paths, malformed files and oversized resources", async (t) => {
  const {
    bytes,
    pdfPages,
  } = require("../../lib/workspace-operations/pdf-source");
  const f = await fixture(t),
    team = f.teamId;
  for (const file of ["other/a", team + "/../a", team + "/missing"])
    await assert.rejects(bytes(team, { storageType: "S3_PATH", file }), {
      status: 422,
    });
  await assert.rejects(bytes(team, await save(f, Buffer.alloc(8388609))), {
    status: 422,
  });
  await assert.rejects(pdfPages(await pdf(["a", "b"]), false, 1), {
    status: 422,
  });
  await assert.rejects(bytes(team, { file: "https://example.com/a" }), {
    status: 422,
  });
  const file =
    "https://a.public.blob.vercel-storage.com/" + team + "/document.pdf";
  const content = await pdf(["abc"]);
  const mock = t.mock.method(
    global,
    "fetch",
    async () => new Response(content),
  );
  assert.deepEqual(
    await bytes(team, { file, storageType: "VERCEL_BLOB" }),
    content,
  );
  mock.mock.mockImplementation(async () => new Response(null, { status: 404 }));
  await assert.rejects(bytes(team, { file, storageType: "VERCEL_BLOB" }), {
    status: 422,
  });
});
test("preserve input and authentication failures on original adapters", async (t) => {
  const h = require("../../app/api/v2/docusend_papermaker/version-diff-overlay/handlers");
  const f = await fixture(t);
  process.env.DOCUSEND_SIGNING_SECRET = process.env.WORKSPACE_EVIDENCE_SECRET;
  await request({ GET: h.handleGetVersionDiffOverlay }, f.req(), 200);
  for (const handler of [
    h.handlePostVersionDiffOverlay,
    h.handlePatchVersionDiffOverlay,
  ]) {
    for (const body of ["{", "{}"]) {
      const r = await handler(
        new Request("http://localhost", { method: "POST", body }),
      );
      assert.equal(r.status, 400);
    }
  }
  assert.equal((await h.handleDeleteVersionDiffOverlay(f.req())).status, 400);
  assert.equal(
    (await h.handleGetVersionDiffOverlay(new Request("http://localhost")))
      .status,
    400,
  );
  assert.equal(
    (await h.handleGetVersionDiffOverlay(f.req(undefined, undefined, "bad")))
      .status,
    401,
  );
});
