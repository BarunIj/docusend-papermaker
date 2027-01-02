const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture, request, exercise } = require("./exercise.cjs");
const api = require("../../app/api/v2/docusend_papermaker/page-anchored-qa/route");
const alias = require("../../app/api/v2/docusend_papermaker/inline-page-anchored-q-a-bidder-isolated-threads/route");

const { attach, pdf, save } = require("./source-fixture.cjs");
test("the same page stays private across two groups, including search, replies and delayed notifications", async (t) => {
  const f = await fixture(t),
    { db, teamId, req } = f,
    room = await f.room(),
    dataroomId = room.id;
  const file = await attach(f, room, "Offer", [await pdf(["Term sheet"])]);
  const participant = async (name) => {
    const person = await f.person("MANAGER");
    await db.user.update({
      where: { id: person.userId },
      data: { emailVerified: new Date() },
    });
    const viewer = await db.viewer.create({
      data: { email: person.email, verified: true, teamId },
    });
    const g = await db.viewerGroup.create({
      data: {
        teamId,
        dataroomId,
        name,
        members: { create: { viewerId: viewer.id } },
        accessControls: {
          create: {
            itemId: file.id,
            itemType: "DATAROOM_DOCUMENT",
            canView: true,
          },
        },
      },
    });
    return { ...person, groupId: g.id };
  };
  const a = await participant("Alpha"),
    b = await participant("Beta");
  const cmd = {
    groupId: a.groupId,
    attachmentId: file.id,
    page: 1,
    quote: "Term sheet",
    question: "Alpha only",
  };
  const read = async (who = f, q = "", status = 200) =>
    request(api, req(undefined, undefined, who.token, "GET", q), status);
  const post = (body, who = f) => req(body, undefined, who.token);
  await request(api, post({ ...cmd, page: 3 }), 422);
  await request(api, post({ ...cmd, quote: "fabricated" }), 422);
  await request(api, post(cmd, b), 404);
  const id = await exercise(t, f, api, alias, cmd, () =>
    db.pageAnchoredQaThread.count({ where: { teamId } }),
  );
  await request(
    api,
    post({ ...cmd, groupId: b.groupId, question: "Beta only" }, b),
    201,
  );
  const reply = (person, groupId, version = 1) =>
    req(
      { id, groupId, version, message: "Confidential" },
      undefined,
      person.token,
      "PATCH",
    );
  await request(api, reply(b, a.groupId), 404);
  await request(api, reply(b, b.groupId), 404);
  await request(api, reply(a, a.groupId), 200);
  await request(api, reply(a, a.groupId), 409);
  const available = await read(a, "&q=confidential");
  assert.equal(available.threads.length, 1);
  assert.equal(available.threads[0].anchor.box.length, 4);
  assert.equal(available.notifications[0].version, 2);
  assert.doesNotMatch(JSON.stringify(await read(b)), /Alpha|Confidential/);
  assert.deepEqual((await read(b, "&q=Confidential")).threads, []);
  await read(b, "&groupId=" + a.groupId, 404);
  await db.viewerGroupMembership.deleteMany({ where: { groupId: a.groupId } });
  assert.deepEqual((await read(a)).notifications, []);
  await request(api, reply(a, a.groupId, 2), 404);
  await db.documentVersion.update({
    where: { id: file.doc.versions[0].id },
    data: { isPrimary: false },
  });
  await db.documentVersion.create({
    data: {
      ...(await save(f, await pdf(["New offer"]))),
      type: "pdf",
      documentId: file.doc.id,
      versionNumber: 2,
      isPrimary: true,
    },
  });
  assert.deepEqual((await read()).notifications, []);
  assert.ok(
    (await read()).threads.every((r) => r.stale && r.question === null),
  );
  await request(api, reply(f, a.groupId, 2), 409);
  await request(
    api,
    req({ id, groupId: a.groupId, version: 2 }, undefined, f.token, "DELETE"),
    200,
  );
  await db.dataroomDocument.delete({ where: { id: file.id } });
  assert.deepEqual((await read()).threads, []);
});
test("original adapters verify revision and parse the text-only fallback", async (t) => {
  const f = await fixture(t),
    { teamId, userId } = f;
  const lib = require("../../lib/page-anchored-qa");
  const repo = new lib.PrismaPageAnchoredQaRepository();
  const data = {
    teamId,
    documentId: "doc",
    bidderGroupId: "bid",
    pageNumber: 1,
    questionText: "why",
    idempotencyKey: "sample",
    status: "OPEN",
    version: 1,
    anchorJson: { textQuote: { exact: "sample" } },
    createdByUserId: userId,
    auditChecksum: "one",
    payloadJson: {},
  };
  assert.ok(
    lib.createQaThreadSchema.safeParse({ ...data, anchor: data.anchorJson })
      .success,
  );
  assert.equal(lib.pageAnchorSchema.safeParse({}).success, false);
  const { id } = await repo.create(data);
  assert.equal((await repo.findByIdempotencyKey(teamId, "sample")).id, id);
  assert.equal((await repo.findById(teamId, id)).id, id);
  assert.equal((await repo.list(data)).length, 1);
  assert.equal((await repo.list({ teamId })).length, 1);
  const patch = { ...data, id, status: "CLOSED", expectedVersion: 1 };
  assert.equal((await repo.updateOptimistic(patch)).version, 2);
  assert.equal(await repo.updateOptimistic(patch), null);
  assert.ok(await repo.deleteById(teamId, id));
  const h =
    require("../../app/api/v2/docusend_papermaker/page-anchored-qa/handlers").createPageAnchoredQaHandlers();
  process.env.DOCUSEND_SIGNING_SECRET = process.env.WORKSPACE_EVIDENCE_SECRET;
  for (const key of ["POST", "DELETE", "PATCH"]) {
    assert.equal(
      (
        await h[key](
          new Request("http://localhost", { method: "POST", body: "{" }),
        )
      ).status,
      400,
    );
    assert.equal((await h[key](f.req({}))).status, 400);
  }
  assert.equal((await h.GET(f.req())).status, 200);
  assert.equal((await h.GET(new Request("http://localhost"))).status, 400);
});
