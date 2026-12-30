const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture, request, exercise } = require("./exercise.cjs");
const api = require("../../app/api/v2/docusend_papermaker/ma-readiness-scorer/route");
const alias = require("../../app/api/v2/docusend_papermaker/automated-ma-index-readiness-gap-scorer/route");

test("the room's edited template and live primary files determine the immutable score", async (t) => {
  const f = await fixture(t),
    { teamId, db, req } = f,
    room = await f.room(),
    roomId = room.id;
  const other = await fixture(t),
    foreign = (await other.room()).id;
  await request(api, req({ roomId: foreign }), 404);
  await request(
    api,
    req(undefined, undefined, f.token, "GET", "&roomId=" + foreign),
    404,
  );
  const doc = await db.document.create({
    data: {
      name: "Ownership schedule.pdf",
      file: "schedule.pdf",
      type: "pdf",
      ownerId: f.userId,
      teamId,
      versions: {
        create: {
          file: "schedule.pdf",
          type: "pdf",
          versionNumber: 1,
          isPrimary: true,
        },
      },
    },
    include: { versions: true },
  });
  const attachment = await db.dataroomDocument.create({
    data: { dataroomId: roomId, documentId: doc.id },
  });
  const file = doc.versions[0];
  const item = {
    id: "ownership",
    title: "Ownership evidence",
    section: "Corporate",
    requirement: "required",
    phrases: ["ownership schedule"],
    confirmation: {
      documentId: attachment.id,
      version: file.id + ":" + file.updatedAt.toISOString(),
    },
  };
  const checklist = { sector: "technology", items: [item] };
  await db.dataroomReadiness.create({
    data: { dataroomId: roomId, checklist },
  });
  const id = await exercise(t, f, api, alias, { roomId }, () =>
    db.maReadinessScore.count({ where: { teamId } }),
  );
  const view = async () => (await request(api, req(), 200)).scores[0];
  const score = await view();
  assert.equal(score.coveragePct, 100);
  assert.equal(score.report.summary.confirmed, 1);
  assert.equal(score.report.items[0].evidence[0].name, doc.name);
  assert.ok(score.report.items[0].evidence[0].index);
  const change = (version, method = "PATCH") =>
    req({ id, version }, undefined, f.token, method);
  await request(api, change(1), 200);
  await request(api, change(1), 409);
  await db.dataroomDocument.delete({ where: { id: attachment.id } });
  assert.equal((await view()).status, "STALE");
  assert.equal((await view()).report, null);
  await request(api, change(2), 409);
  await request(api, change(2, "DELETE"), 200);
  await request(api, change(3), 404);
  await request(api, req({ roomId }), 201);
  assert.equal((await view()).coveragePct, 0);
  await db.dataroomReadiness.update({
    where: { dataroomId: roomId },
    data: {
      revision: 2,
      checklist: {
        sector: "general",
        items: [{ ...item, requirement: "optional" }],
      },
    },
  });
  assert.equal((await view()).status, "STALE");
  await request(api, req({ roomId }), 409);
  const r = await request(
    api,
    req({ roomId: foreign }, undefined, other.token),
    403,
  );
  assert.ok(r.error);
});
test("legacy query validation rejects unsafe limits and unsupported edits", async (t) => {
  const f = await fixture(t);
  const h = require("../../app/api/v2/docusend_papermaker/ma-readiness-scorer/handlers");
  const lib = require("../../lib/ma-readiness-scorer");
  assert.equal(
    lib.listMaReadinessScoresSchema.safeParse({ teamId: f.teamId, limit: 201 })
      .success,
    false,
  );
  assert.equal(
    (
      await h.handleGet(
        f.req(undefined, undefined, f.token, "GET", "&limit=-1"),
      )
    ).status,
    400,
  );
  for (const fn of [h.handlePost, h.handlePatch, h.handleDelete])
    assert.equal((await fn(f.req({}))).status, 400);
});
test("legacy boundaries reject missing team, malformed JSON and unavailable storage without details", async (t) => {
  const h = require("../../app/api/v2/docusend_papermaker/ma-readiness-scorer/handlers");
  const f = await fixture(t);
  assert.equal(
    (await h.handleGet(new Request("http://localhost/"))).status,
    400,
  );
  for (const fn of [h.handlePost, h.handlePatch]) {
    const res = await fn(
      new Request("http://localhost/test", { method: "POST", body: "{" }),
    );
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, "INVALID_JSON");
  }
  const result = await h.handleGet(
    f.req(undefined, undefined, f.token, "GET", "&id=missing"),
    {
      service: {
        getScore: async () => {
          throw Error("private connection details");
        },
      },
    },
  );
  assert.equal(result.status, 500);
  assert.doesNotMatch(await result.text(), /private connection/);
});

test("an ambiguous primary revision cannot count toward a diligence score", async (t) => {
  const f = await fixture(t),
    { db, teamId, req } = f,
    roomId = (await f.room()).id;
  const doc = await db.document.create({
    data: {
      name: "Ownership schedule.pdf",
      file: "schedule.pdf",
      type: "pdf",
      ownerId: f.userId,
      teamId,
      versions: {
        create: [1, 2].map((versionNumber) => ({
          file: "schedule-" + versionNumber + ".pdf",
          type: "pdf",
          versionNumber,
          isPrimary: true,
        })),
      },
    },
  });
  await db.dataroomDocument.create({
    data: { dataroomId: roomId, documentId: doc.id },
  });
  const item = {
    id: "ownership",
    title: "Ownership evidence",
    section: "Corporate",
    requirement: "required",
    phrases: ["ownership schedule"],
  };
  await db.dataroomReadiness.create({
    data: {
      dataroomId: roomId,
      checklist: { sector: "technology", items: [item] },
    },
  });
  const issue = async () => (await request(api, req({ roomId }), 201)).target;
  const get = async (id) =>
    (await request(api, req(), 200)).scores.find((s) => s.id === id);
  const first = await issue();
  assert.equal((await get(first)).coveragePct, 0);
  await db.documentVersion.updateMany({
    where: { documentId: doc.id, versionNumber: 1 },
    data: { isPrimary: false },
  });
  assert.equal((await get(first)).status, "STALE");
  const current = await get(await issue());
  assert.equal(current.coveragePct, 100);
  assert.equal(current.report.items[0].evidence[0].number, 2);
});
