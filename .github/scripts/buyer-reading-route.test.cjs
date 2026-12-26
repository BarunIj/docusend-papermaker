const { PrismaClient } = require("@prisma/client");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");

function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports };
}

test("page analytics, buyer readings and lead alerts share the same authorized room visit", async (t) => {
  const url = new URL(
    process.env.POSTGRES_PRISMA_URL ?? "postgresql://invalid",
  );
  assert.ok(
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
      url.pathname.endsWith("_test"),
    "Use a local PostgreSQL test database",
  );
  const db = new PrismaClient();
  globalThis.prisma = db;
  const team = await db.team.create({
    data: { name: "Buyer test " + randomUUID(), limits: { datarooms: 1 } },
  });
  const teamId = team.id;
  t.after(async () => {
    try {
      await db.team.delete({ where: { id: teamId } });
    } finally {
      await db.$disconnect();
    }
  });
  const document = await db.document.create({
    data: {
      teamId,
      name: "Buyer test.pdf",
      file: "fixture",
      type: "pdf",
      versions: {
        create: {
          versionNumber: 1,
          isPrimary: true,
          file: "fixture",
          type: "pdf",
          numPages: 4,
          pages: {
            create: {
              pageNumber: 1,
              metadata: { wordCount: 120 },
              file: "page",
            },
          },
        },
      },
    },
  });
  const documentId = document.id;
  const room = await db.dataroom.create({
    data: {
      teamId,
      pId: "dr_" + randomUUID(),
      name: "Room",
      documents: { create: { documentId } },
    },
  });
  const dataroomId = room.id;
  const link = await db.link.create({
    data: { teamId, dataroomId, linkType: "DATAROOM_LINK" },
  });
  const viewer = await db.viewer.create({
    data: { teamId, email: "reader@example.invalid", verified: true },
  });
  const shared = {
    teamId,
    dataroomId,
    linkId: link.id,
    viewerId: viewer.id,
    verified: true,
  };
  const parent = await db.view.create({
    data: { ...shared, viewType: "DATAROOM_VIEW" },
  });
  const visit = await db.view.create({
    data: { ...shared, documentId, dataroomViewId: parent.id },
  });
  const session = { ...shared, viewId: parent.id };
  let lookups = 0;
  const readings = [];
  const views = [];
  const leads = [];
  process.env.TINYBIRD_TOKEN = "fixture";
  stub("@/lib/auth/link-session", {
    verifyLinkSessionInPagesRouter: async () => null,
  });
  stub("@/lib/auth/dataroom-auth", {
    getDataroomSessionByLinkIdInPagesRouter: async (req, id) => {
      lookups++;
      return req.headers.cookie && id === link.id ? session : null;
    },
  });
  stub("@/lib/tinybird", {
    publishPageView: async (event) => views.push(event),
  });
  stub("@/lib/tracking/schedule-hot-lead", {
    scheduleHotLeadCheck: (id) => leads.push(id),
  });
  stub("@/lib/tinybird/buyer-reading", {
    BUYER_READING_PAGE_LIMIT: 8000,
    publishBuyerReading: async (event) => readings.push(event),
    getBuyerReadingPages: async ({ dataroomId: id, viewIds }) => {
      assert.equal(id, dataroomId);
      assert.equal(viewIds, visit.id);
      return {
        data: readings.map((row) => ({
          ...row,
          first_at: row.sample_time,
          last_at: row.sample_time,
          active_ms: row.duration_ms,
        })),
      };
    },
  });
  const handle = require("@/pages/api/record_view").default;
  async function post(extra = {}, headers = {}) {
    const req = {
      method: "POST",
      headers: { "user-agent": "Mozilla/5.0", cookie: "valid", ...headers },
      body: {
        linkId: link.id,
        documentId,
        viewId: visit.id,
        duration: 30000,
        pageNumber: 1,
        ...extra,
      },
    };
    const res = {
      status(code) {
        this.code = code;
        return this;
      },
      json() {},
    };
    await handle(req, res);
    return res.code;
  }
  assert.equal(await post({}, { cookie: "" }), 403);
  assert.equal(await post({ dataroomId: "wrong" }), 403);
  assert.equal(await post({ viewId: parent.id }), 403);
  assert.deepEqual([views.length, readings.length, leads.length], [0, 0, 0]);

  // The unload beacon can omit the room ID. Resolve it once, server-side.
  lookups = 0;
  assert.equal(await post(), 200);
  assert.equal(lookups, 1);
  assert.equal(views[0].dataroomId, dataroomId);
  assert.deepEqual(leads, [visit.id]);
  assert.equal(readings.length, 1);
  assert.equal(readings[0].duration_ms, 15000);
  assert.equal(readings[0].event_id, views[0].id);
  assert.equal(readings[0].view_id, visit.id);
  assert.equal(readings[0].dataroom_id, dataroomId);

  assert.equal(
    await post({}, { "user-agent": "Mozilla/5.0 HeadlessChrome" }),
    200,
  );
  assert.equal(await post({ pageNumber: 5 }), 200);
  assert.equal(await post({ versionNumber: 2 }), 200);
  session.verified = false;
  assert.equal(await post(), 200);
  session.verified = true;
  assert.equal(readings.length, 1);
  const { loadBuyerEngagement } = require("@/lib/buyer-engagement/room");
  const report = await loadBuyerEngagement(
    teamId,
    dataroomId,
    Date.now() + 1000,
  );
  assert.equal(report.buyers.length, 1);
  assert.equal(report.buyers[0].email, viewer.email);
  assert.equal(report.buyers[0].densityPages, 1);
  assert.equal(report.buyers[0].activeSeconds, 15);

  await db.view.update({ where: { id: visit.id }, data: { isArchived: true } });
  assert.equal(await post(), 403);
  assert.equal(readings.length, 1);
  assert.deepEqual(
    (await loadBuyerEngagement(teamId, dataroomId, Date.now() + 1000)).buyers,
    [],
  );
});
