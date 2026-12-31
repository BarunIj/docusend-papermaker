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
  assert.equal(changed.summary, null);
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

test("persisted revision comparisons stay within the render budget and replay once", async (t) => {
  const f = await fixture(t),
    room = await f.room();
  const file = await attach(f, room, "Terms", [
    await pdf(["Terms", "Price", "Appendix"]),
    await pdf([["Terms", 310], "New price", "Appendix"]),
  ]);
  const payload = { attachmentId: file.id, fromVersion: 1, toVersion: 2 };
  const key = crypto.randomUUID();
  const created = await request(api, f.req(payload, key), 201);
  const replay = await request(alias, f.req(payload, key), 200);
  assert.equal(replay.target, created.target);
  assert.equal(replay.replayed, true);
  const rows = await f.db.versionDiffOverlay.findMany({
    where: { teamId: f.teamId },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, created.target);
  const ms = rows[0].renderLatencyMs;
  assert.ok(
    Number.isInteger(ms) && ms >= 0 && ms < 1500,
    "PDF comparison exceeded its 1.5 second budget",
  );
  console.log("Three-page PDF render ms", ms);
  const [report] = (await request(api, f.req(), 200)).reports;
  assert.equal(report.pages.length, 3);
  assert.equal(report.pages[0].right.lines[0].kind, "Moved");
  assert.ok(report.pages[1].changedPixels > 0);
  assert.equal(report.pages[2].status, "Identical");
});

test("repeated headings reserve exact matches and reviews remain bound to the room", async (t) => {
  const f = await fixture(t);
  const original = await f.room();
  const file = await attach(f, original, "Offer", [
    await pdf(["Terms", "Terms"]),
    await pdf(["Price", "Terms"]),
  ]);
  const body = { attachmentId: file.id, fromVersion: 1, toVersion: 2 };
  const { target } = await request(api, f.req(body), 201);
  const [report] = (await request(alias, f.req(), 200)).reports;
  const [first, second] = report.pages;
  assert.equal(first.left.lines[0].kind, "Removed");
  assert.equal(first.right.lines[0].kind, "Added");
  assert.equal(second.status, "Identical");
  assert.deepEqual(second.left.lines, []);
  assert.deepEqual(second.right.lines, []);
  const destination = await f.room();
  await f.db.dataroomDocument.update({
    where: { id: file.id },
    data: { dataroomId: destination.id },
  });
  await request(
    alias,
    f.req({ id: target, version: 1 }, undefined, f.token, "PATCH"),
    409,
  );
  const row = await f.db.versionDiffOverlay.findUniqueOrThrow({
    where: { id: target },
  });
  assert.equal(row.status, "READY");
  assert.equal(row.version, 1);
  assert.deepEqual((await request(api, f.req(), 200)).reports, []);
});

test("summaries tie unique value changes to both source pages and leave ambiguous fields unpaired", async (t) => {
  const f = await fixture(t);
  const file = await attach(f, await f.room(), "Terms", [
    await pdf(["Price: USD 100", "Rate: 1%", "Rate: 2%", "Expiry"]),
    await pdf(["Expiry", "Rate: 3%", "Rate: 4%", "Price: USD 125"]),
  ]);
  await request(
    api,
    f.req({ attachmentId: file.id, fromVersion: 1, toVersion: 2 }),
    201,
  );
  const [report] = (await request(alias, f.req(), 200)).reports;
  assert.deepEqual(report.summary, {
    added: 3,
    removed: 3,
    moved: 1,
    changes: [
      {
        label: "Price",
        from: "USD 100",
        to: "USD 125",
        fromPage: 1,
        toPage: 4,
      },
    ],
  });
});
