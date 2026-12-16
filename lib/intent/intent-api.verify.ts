import { PDF } from "@libpdf/core";
import assert from "node:assert/strict";
import test from "node:test";

// Isolate external providers in this test process. The handlers and RBAC
// wrapper are the production modules.
function stub(name: string, exports: object) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports } as NodeModule;
}

let signedIn = false;
let membership = {
  role: "ADMIN",
  status: "ACTIVE",
  blockedAt: null as Date | null,
  team: { id: "t", plan: "business" },
};
let published = 0;
let publishedRoom: string | null = null;
const scheduled: string[] = [];
const ids = { linkId: "link", documentId: "doc", viewId: "visit" };
const db = {
  userTeam: { findUnique: async () => membership },
  userDataroom: { findMany: async () => [] },
  document: {
    findUnique: async ({ where }: any) =>
      where.id === "doc" && where.teamId === "t"
        ? { numPages: 5, versions: [] }
        : null,
  },
  documentIntentSettings: { upsert: async ({ update }: any) => update },
  view: {
    findFirst: async ({ where }: any) =>
      where.dataroomViewId === "parent" && where.id === "roomVisit"
        ? { id: where.id }
        : null,
  },
};
globalThis.prisma = db as unknown as typeof globalThis.prisma;
stub("next-auth", {
  getServerSession: async () => (signedIn ? { user: { id: "u" } } : null),
});
stub("@/pages/api/auth/[...nextauth]", { authOptions: {} });
stub("@/lib/auth/auth-options", { authOptions: {} });
stub("@/lib/auth/link-session", {
  verifyLinkSessionInPagesRouter: async (req: any, linkId: string) =>
    req.headers.cookie && linkId === ids.linkId
      ? { ...ids, linkType: "DOCUMENT_LINK" }
      : null,
});
stub("@/lib/auth/dataroom-auth", {
  getDataroomSessionByLinkIdInPagesRouter: async (req: any, linkId: string) =>
    req.headers.cookie && linkId === ids.linkId
      ? { viewId: "parent", dataroomId: "room", verified: true }
      : null,
  verifyDataroomSessionInPagesRouter: async (
    req: any,
    linkId: string,
    room: string,
  ) =>
    req.headers.cookie && room === "room" && linkId === ids.linkId
      ? { viewId: "parent" }
      : null,
});
stub("@/lib/tinybird", {
  publishPageView: async (event: { dataroomId: string | null }) => {
    publishedRoom = event.dataroomId;
    published++;
  },
  recordVideoView: async () => {
    published++;
  },
});
stub("@/lib/tracking/schedule-hot-lead", {
  scheduleHotLeadCheck: (id: string) => scheduled.push(id),
});
stub("@/lib/utils", {
  buildAttachmentDispositionForName: (name: string) => name,
  getFileNameWithPdfExtension: (name: string) => name + ".pdf",
  capitalize: (s: string) => s,
  log: () => {},
  getDomainWithoutWWW: () => "",
});
const preview = require("@/pages/api/intent/score").default;
const settings =
  require("@/pages/api/teams/[teamId]/documents/[id]/intent").default;
const webhooks = require("@/pages/api/teams/[teamId]/webhooks/index").default;
const page = require("@/pages/api/record_view").default;
const video = require("@/pages/api/record_video_view").default;

async function request(
  handler: Function,
  body: object,
  method = "POST",
  id = "doc",
  cookie = "fixture",
) {
  const response = {
    statusCode: 200,
    data: undefined as any,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(value: unknown) {
      this.data = value;
    },
    send(value: unknown) {
      this.data = value;
    },
    end() {},
    setHeader() {},
  };
  await handler(
    {
      body,
      method,
      query: { teamId: "t", id },
      headers: { cookie, "user-agent": "Fixture" },
    },
    response,
  );
  return response;
}

test("authenticated preview rejects all dispatch inputs", async () => {
  const input = {
    totalDurationMs: 180000,
    completionRate: 100,
    highIntentPageDwellMs: 60000,
  };
  assert.equal((await request(preview, input, "GET")).statusCode, 405);
  assert.equal((await request(preview, input)).statusCode, 401);
  signedIn = true;
  for (const extra of [
    { triggerAlert: true },
    { teamId: "t" },
    { ...ids },
    { ...ids, teamId: "t", triggerAlert: true },
    { threshold: 101 },
    { totalDurationMs: -1 },
  ]) {
    assert.equal(
      (await request(preview, { ...input, ...extra })).statusCode,
      400,
    );
  }
  const { data } = await request(preview, input);
  assert.equal(data.intent.isHotLead, true);
  assert.equal(data.alertDispatched, false);
  assert.equal(data.webhooksCount, 0);
  assert.deepEqual(scheduled, []);
});

test("only active managers and admins can change settings or manage subscriptions", async () => {
  signedIn = true;
  const valid = { threshold: 80, keyPages: [4, 2, 4] };
  const initial = membership;
  for (const denied of [
    { role: "MEMBER" },
    { role: "DATAROOM_MEMBER" },
    { status: "INACTIVE" },
    { blockedAt: new Date() },
  ]) {
    membership = { ...initial, ...denied };
    assert.equal((await request(settings, valid, "PUT")).statusCode, 403);
    assert.equal((await request(webhooks, {}, "GET")).statusCode, 403);
  }
  membership = { ...initial, role: "MANAGER" };
  assert.equal(
    (await request(settings, valid, "PUT", "foreign")).statusCode,
    404,
  );
  for (const extra of [
    { keyPages: [6] },
    { threshold: 0 },
    { threshold: 100.1 },
    { teamId: "another" },
    { keyPages: [-1] },
  ]) {
    assert.equal(
      (await request(settings, { ...valid, ...extra }, "PUT")).statusCode,
      400,
    );
  }
  assert.deepEqual((await request(settings, valid, "PUT")).data, {
    threshold: 80,
    keyPages: [2, 4],
  });
});

test("only session-bound page and countable video events schedule checks", async () => {
  const input = { ...ids, pageNumber: 1, duration: 10000 };
  assert.equal((await request(page, input, "POST", "doc", "")).statusCode, 403);
  for (const extra of [
    { viewId: "other" },
    { documentId: "other" },
    { linkId: "other" },
    { dataroomId: "room" },
  ]) {
    assert.equal((await request(page, { ...input, ...extra })).statusCode, 403);
  }
  for (const extra of [
    { duration: -1 },
    { pageNumber: 0 },
    { pageNumber: null },
  ]) {
    assert.equal((await request(page, { ...input, ...extra })).statusCode, 400);
  }
  assert.equal(published, 0);
  assert.equal((await request(page, input)).statusCode, 200);
  assert.equal(
    (await request(page, { ...input, viewId: "roomVisit", dataroomId: "room" }))
      .statusCode,
    200,
  );
  // The default PDF viewer can omit the room ID on unload.
  const roomEvent = { ...input, viewId: "roomVisit" };
  assert.equal((await request(page, roomEvent)).statusCode, 200);
  assert.equal(publishedRoom, "room");
  assert.equal(
    (await request(page, { ...roomEvent, dataroomId: "another" })).statusCode,
    403,
  );
  assert.equal(
    (await request(page, roomEvent, "POST", "doc", "")).statusCode,
    403,
  );
  const event = {
    ...ids,
    timestamp: new Date().toISOString(),
    startTime: 0,
    endTime: 10,
    playbackRate: 1,
    volume: 1,
    eventType: "played",
  };
  assert.equal(
    (await request(video, { ...event, viewId: "other" })).statusCode,
    403,
  );
  assert.equal(
    (await request(video, { ...event, endTime: 0 })).statusCode,
    200,
  );
  assert.equal((await request(video, event)).statusCode, 200);
  assert.deepEqual(scheduled, ["visit", "roomVisit", "roomVisit", "visit"]);
  assert.equal(published, 5);
});

test("only ready downloads schedule alerts for the matching document visit", async (t) => {
  Object.assign(process.env, {
    NEXTAUTH_URL: "http://localhost:3000",
    INTERNAL_API_KEY: "test-only",
    NEXT_PRIVATE_UPLOAD_DISTRIBUTION_HOST: "example.invalid",
  });
  const before = scheduled.length;
  const recorded: string[] = [];
  const link = {
    teamId: "t",
    linkType: "DOCUMENT_LINK",
    allowDownload: true,
    enableWatermark: true,
    watermarkConfig: {
      text: "Confidential",
      fontSize: 18,
      color: "#222222",
      rotation: 0,
      opacity: 0.35,
      position: "middle-center",
      isTiled: false,
    },
  };
  const document = {
    id: ids.documentId,
    name: "Proposal",
    teamId: "t",
    versions: [{ type: "pdf", file: "demo.pdf", numPages: 1 }],
  };
  let previous = true;
  Object.assign(db.view, {
    findUnique: async ({ where }: any) => ({
      id: where.id,
      viewedAt: new Date(),
      link,
      document,
      dataroom: { id: "room", documents: [{ id: "rd", document }] },
    }),
    findFirst: async ({ where }: any) => {
      assert.equal(where.documentId, ids.documentId);
      assert.equal(where.linkId, ids.linkId);
      assert.equal(where.dataroomViewId, "parent");
      assert.equal(where.dataroomId, "room");
      assert.equal(where.teamId, "t");
      return previous ? { id: "roomVisit" } : null;
    },
    update: async ({ where }: any) => {
      recorded.push(where.id);
      return { id: where.id };
    },
    create: async ({ data }: any) => {
      assert.equal(data.dataroomViewId, "parent");
      assert.equal(data.documentId, ids.documentId);
      recorded.push("created");
      return { id: "created" };
    },
  });
  stub("@/lib/integrations/slack/events", {
    notifyDocumentDownload: async () => {},
  });
  let url = "https://example.invalid/demo.pdf";
  stub("@/lib/files/get-file", { getFile: async () => url });
  const direct = require("@/pages/api/links/download/index").default;
  const room = require("@/pages/api/links/download/dataroom-document").default;
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "fixture outage" }, { status: 500 }),
  );
  for (const handler of [direct, room]) {
    assert.equal((await request(handler, ids)).statusCode, 500);
  }
  assert.equal(fetch.mock.callCount(), 2);
  fetch.mock.mockImplementation(
    async () => new Response("%PDF-1.7\ntruncated"),
  );
  for (const handler of [direct, room]) {
    assert.equal((await request(handler, ids)).statusCode, 502);
  }
  assert.deepEqual(recorded, []);
  assert.equal(scheduled.length, before);

  const pdf = PDF.create();
  pdf.addPage({ width: 612, height: 792 });
  const bytes = await pdf.save();
  fetch.mock.mockImplementation(async () => new Response(bytes));
  for (const handler of [direct, room]) {
    assert.equal((await request(handler, ids)).statusCode, 200);
  }
  previous = false;
  assert.equal((await request(room, ids)).statusCode, 200);
  assert.deepEqual(recorded, [ids.viewId, "roomVisit", "created"]);
  assert.deepEqual(scheduled.slice(before), recorded);

  link.enableWatermark = false;
  url = "";
  for (const handler of [direct, room]) {
    assert.equal((await request(handler, ids)).statusCode, 502);
  }
  assert.equal(recorded.length, 3);
  assert.deepEqual(scheduled.slice(before), recorded);
});
