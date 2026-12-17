const assert = require("node:assert/strict");
const test = require("node:test");

function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports };
}

test("buyer reading requires the recorded session and reports stay within the authorized room", async (t) => {
  const now = Date.now();
  const viewedAt = new Date(now - 4 * 60 * 60 * 1000);
  const savedToken = process.env.TINYBIRD_TOKEN;
  t.after(() => {
    if (savedToken === undefined) delete process.env.TINYBIRD_TOKEN;
    else process.env.TINYBIRD_TOKEN = savedToken;
  });
  process.env.TINYBIRD_TOKEN = "fixture";

  const event = {
    id: "event",
    documentId: "document",
    linkId: "link",
    viewId: "view",
    time: now,
    duration: 45_000,
    pageNumber: "1",
    ua: "Mozilla/5.0",
  };
  const published = [];
  let publisherEnabled = true;
  let sessionLookups = 0;
  let session = null;
  let entitled = false;
  let role = "DATAROOM_MEMBER";
  let roomSession = {
    dataroomId: "room",
    linkId: event.linkId,
    viewId: "room-view",
    viewerId: "buyer",
    verified: true,
  };
  let authorizedView = true;

  stub("next-auth", { getServerSession: async () => session });
  stub("@/lib/auth/auth-options", { authOptions: {} });
  stub("@/lib/auth/dataroom-auth", {
    getDataroomSessionByLinkIdInPagesRouter: async () => {
      sessionLookups++;
      return roomSession;
    },
  });
  stub("@/lib/tinybird/buyer-reading", {
    BUYER_READING_PAGE_LIMIT: 8_000,
    publishBuyerReading: async (row) => {
      if (!publisherEnabled) throw new Error("Pipe unavailable");
      published.push(row);
    },
    getBuyerReadingPages: async ({ dataroomId, viewIds }) => {
      assert.equal(dataroomId, "room");
      assert.equal(viewIds, "view");
      const page = {
        view_id: "view",
        link_id: "link",
        document_id: "document",
        version_number: 1,
        page_number: 1,
        active_ms: 15_000,
        first_at: viewedAt.getTime() + 15_000,
        last_at: viewedAt.getTime() + 20_000,
      };
      return { data: [page, { ...page, view_id: "unrelated" }] };
    },
  });
  stub("@/lib/prisma", {
    __esModule: true,
    default: {
      userTeam: {
        findUnique: async () => ({
          role,
          status: "ACTIVE",
          blockedAt: null,
          team: { id: "team" },
        }),
      },
      userDataroom: {
        findMany: async () => (entitled ? [{ dataroomId: "room" }] : []),
      },
      dataroom: {
        findUnique: async ({ where }) => {
          assert.deepEqual(where, { id: "room", teamId: "team" });
          return { id: "room", name: "Acquisition room" };
        },
      },
      user: { findMany: async () => [{ email: "team@example.com" }] },
      view: {
        findFirst: async ({ where }) => {
          assert.equal(where.id, event.viewId);
          assert.equal(where.verified, true);
          assert.equal(where.dataroomId, "room");
          assert.equal(where.dataroomViewId, "room-view");
          assert.equal(where.viewerId, "buyer");
          assert.equal(where.documentId, event.documentId);
          assert.equal(where.document.versions.some.versionNumber, 1);
          return authorizedView ? { id: event.viewId } : null;
        },
        findMany: async ({ where }) => {
          assert.equal(where.dataroomId, "room");
          assert.equal(where.viewer.teamId, "team");
          assert.equal(where.document.teamId, "team");
          assert.equal(where.verified, true);
          if (where.viewedAt.lt < viewedAt) return [];
          const valid = {
            id: "view",
            dataroomViewId: "room-view",
            linkId: "link",
            documentId: "document",
            viewedAt,
            viewer: { email: "BUYER@example.com" },
          };
          return [
            valid,
            {
              ...valid,
              id: "member-view",
              viewer: { email: "team@EXAMPLE.com" },
            },
          ];
        },
      },
      documentVersion: {
        findMany: async ({ where }) => {
          assert.equal(where.document.teamId, "team");
          assert.deepEqual(where.OR, [
            { documentId: "document", versionNumber: 1 },
          ]);
          return [
            {
              id: "version",
              documentId: "document",
              versionNumber: 1,
              numPages: 5,
              document: {
                name: "Finances",
                datarooms: [{ id: "room-document" }],
              },
            },
          ];
        },
      },
      documentPage: {
        findMany: async ({ where }) => {
          assert.deepEqual(where.OR, [
            { versionId: "version", pageNumber: { in: [1] } },
          ]);
          return [
            {
              versionId: "version",
              pageNumber: 1,
              metadata: { wordCount: 60 },
            },
          ];
        },
      },
    },
  });

  const {
    recordBuyerReading,
  } = require("@/lib/buyer-engagement/record-reading");
  await recordBuyerReading(
    { headers: {} },
    { ...event, ua: "Mozilla/5.0 HeadlessChrome" },
  );
  await recordBuyerReading({ headers: {} }, { ...event, bot: true });
  assert.equal(sessionLookups, 0);

  await recordBuyerReading(
    { headers: {} },
    { ...event, dataroomId: "another-room" },
  );
  roomSession.verified = false;
  await recordBuyerReading({ headers: {} }, event);
  roomSession.verified = true;
  authorizedView = false;
  await recordBuyerReading({ headers: {} }, event);
  assert.equal(published.length, 0);

  authorizedView = true;
  await recordBuyerReading({ headers: {} }, event);
  assert.deepEqual(published[0], {
    event_id: "event",
    dataroom_id: "room",
    view_id: "view",
    link_id: "link",
    document_id: "document",
    version_number: 1,
    page_number: 1,
    sample_time: now,
    duration_ms: 15_000,
  });
  publisherEnabled = false;
  await assert.doesNotReject(recordBuyerReading({ headers: {} }, event));

  const route =
    require("@/pages/api/teams/[teamId]/datarooms/[id]/buyer-engagement").default;
  async function request(format) {
    const res = {
      code: 200,
      headers: {},
      status(code) {
        this.code = code;
        return this;
      },
      setHeader(name, value) {
        this.headers[name] = value;
      },
      json(value) {
        this.value = value;
        return this;
      },
      send(value) {
        this.value = value;
        return this;
      },
    };
    await route(
      { method: "GET", query: { id: "room", teamId: "team", format } },
      res,
    );
    return res;
  }

  assert.equal((await request()).code, 401);
  session = { user: { id: "staff" } };
  assert.equal((await request()).code, 403);
  entitled = true;
  delete process.env.TINYBIRD_TOKEN;
  assert.equal((await request()).value.status, "unconfigured");
  process.env.TINYBIRD_TOKEN = "fixture";

  const response = await request();
  assert.equal(response.headers["Cache-Control"], "private, no-store");
  assert.equal(response.value.status, "ready");
  assert.equal(response.value.report.buyers.length, 1);
  assert.equal(response.value.report.buyers[0].email, "buyer@example.com");
  assert.equal(response.value.report.buyers[0].densityPages, 1);
  assert.deepEqual(response.value.report.dropOffs, []);
  assert.equal(response.value.canExport, false);
  assert.equal((await request("csv")).code, 403);
  role = "MEMBER";
  assert.equal((await request("csv")).code, 403);
  role = "ADMIN";
  assert.equal((await request()).value.canExport, true);
  const csv = await request("csv");
  assert.equal(
    csv.headers["Content-Disposition"],
    'attachment; filename="buyer-engagement.csv"',
  );
  assert.match(csv.value, /buyer@example\.com,\d+,1,1,15,/);
  assert.doesNotMatch(csv.value, /team@example/);
});
