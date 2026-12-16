import { PrismaClient } from "@prisma/client";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";

import { webhookPayloadSchema } from "@/lib/zod/schemas/webhooks";

// Run after prisma migrate deploy, using an isolated local *_test database.
const url = new URL(process.env.POSTGRES_PRISMA_URL ?? "postgresql://invalid");
assert.ok(
  ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
    url.pathname.endsWith("_test"),
  "Use a local PostgreSQL database ending in _test",
);
const db = new PrismaClient();
globalThis.prisma = db;
process.env.NEXT_PUBLIC_BASE_URL = "https://app.example.invalid";
process.env.TRIGGER_SECRET_KEY = "test-key";

function stub(name: string, exports: object) {
  const id = require.resolve(name);
  require.cache[id] = { id, loaded: true, exports } as NodeModule;
}
let pages = [{ pageNumber: "1", sum_duration: 1000 }];
const deliveries: any[] = [];
let rejectSecond = false;
const jobs: string[] = [];
const work: Promise<void>[] = [];
let userId = "";
stub("@/lib/tinybird", { getViewPageDuration: async () => ({ data: pages }) });
stub("@/lib/cron", {
  qstash: {
    publishJSON: async (request: any) => {
      deliveries.push(request);
      if (rejectSecond && request.url.endsWith("/two"))
        throw new Error("fixture outage");
      return { messageId: randomUUID() };
    },
  },
});
stub("@vercel/functions", {
  waitUntil: (promise: Promise<void>) => work.push(promise),
});
stub("@trigger.dev/sdk", {
  tasks: {
    trigger: async (id: string, payload: { viewId: string }) => {
      assert.equal(id, "evaluate-hot-lead");
      jobs.push(payload.viewId);
    },
  },
});
stub("next-auth", { getServerSession: async () => ({ user: { id: userId } }) });
stub("@/lib/auth/auth-options", { authOptions: {} });
stub("@/lib/utils", { log: () => {} });
stub("@/lib/errorHandler", {
  errorhandler: (e: Error) => {
    throw e;
  },
});
const { dispatchHotLeadAlert } = require("./send-hot-lead-alert");
const { scheduleHotLeadCheck } = require("@/lib/tracking/schedule-hot-lead");
const { visitCounts } = require("./visit-counts");
const views =
  require("@/pages/api/teams/[teamId]/documents/[id]/views/index").default;

async function visitors(query: object) {
  const res = {
    code: 200,
    data: undefined as any,
    status(code: number) {
      this.code = code;
      return this;
    },
    json(data: object) {
      this.data = data;
    },
    end() {},
  };
  await views({ method: "GET", query }, res);
  return res;
}

test("recorded visits, permissions, one signed crossing and partial retries", async (t) => {
  const { id: teamId } = await db.team.create({
    data: { name: "Intent test", plan: "business" },
  });
  const { id: other } = await db.team.create({
    data: { name: "Other team", plan: "business" },
  });
  t.after(async () => {
    await db.team.deleteMany({ where: { id: { in: [teamId, other] } } });
    if (userId) await db.user.delete({ where: { id: userId } });
    await db.$disconnect();
  });
  const user = await db.user.create({
    data: { teams: { create: { teamId, role: "ADMIN" } } },
  });
  userId = user.id;
  const { id: documentId } = await db.document.create({
    data: {
      teamId,
      type: "pdf",
      name: "Acme offer",
      file: "fixture",
      numPages: 2,
    },
  });
  const { id: linkId } = await db.link.create({ data: { teamId, documentId } });
  const { id: viewerId } = await db.viewer.create({
    data: { teamId, email: "test@example.invalid" },
  });
  const values = {
    teamId,
    documentId,
    linkId,
    viewerId,
    viewerName: "Asha Roy",
    viewerEmail: "test@example.invalid",
    verified: true,
  };
  const visit = await db.view.create({
    data: { ...values, viewedAt: new Date(Date.now() - 300000) },
  });
  const viewId = visit.id;
  const firstId = "wh_" + randomUUID();
  const secondId = "wh_" + randomUUID();
  const webhook = {
    teamId,
    secret: "whsec_fixture",
    name: "Hot leads",
    triggers: ["lead.hot"],
  };
  scheduleHotLeadCheck(viewId);
  await Promise.all(work);
  assert.deepEqual(jobs, []);
  await db.webhook.create({
    data: { ...webhook, pId: firstId, url: "https://example.invalid/one" },
  });
  await db.webhook.create({
    data: {
      ...webhook,
      teamId: other,
      pId: "wh_" + randomUUID(),
      url: "https://example.invalid/other",
    },
  });
  scheduleHotLeadCheck(viewId);
  await Promise.all(work);
  assert.deepEqual(jobs, [viewId]);
  assert.equal(await dispatchHotLeadAlert(viewId), 0);
  assert.equal(await db.hotLeadAlert.count({ where: { viewId } }), 0);
  pages = [
    { pageNumber: "1", sum_duration: 30000 },
    { pageNumber: "2", sum_duration: 90000 },
  ];
  const dashboard = await visitors({ teamId, id: documentId });
  assert.equal(dashboard.code, 200);
  const observed = dashboard.data.viewsWithDuration[0].visitIntent;
  assert.equal(observed.intent.score, 70);
  assert.deepEqual(observed.topPages, [2, 1]);
  assert.equal(dashboard.data.documentName, "Acme offer");
  assert.equal(dashboard.data.canEditIntent, true);

  for (const plan of ["free", "pro"]) {
    await db.team.update({ where: { id: teamId }, data: { plan } });
    assert.equal(await dispatchHotLeadAlert(viewId), 0);
  }
  await db.team.update({
    where: { id: teamId },
    data: {
      plan: "business",
      pausedAt: new Date(),
      pauseStartsAt: new Date(Date.now() - 1000),
      pauseEndsAt: new Date(Date.now() + 60000),
    },
  });
  assert.equal(await dispatchHotLeadAlert(viewId), 0);
  await db.team.update({
    where: { id: teamId },
    data: { pausedAt: null, pauseStartsAt: null, pauseEndsAt: null },
  });
  const foreign = await db.view.create({ data: { ...values, teamId: other } });
  const archived = await db.view.create({
    data: { ...values, isArchived: true },
  });
  for (const id of [foreign.id, archived.id, "missing"])
    assert.equal(await dispatchHotLeadAlert(id), 0);
  assert.equal(deliveries.length, 0);

  await Promise.all(
    Array.from({ length: 6 }, () => dispatchHotLeadAlert(viewId)),
  );
  assert.equal(deliveries.length, 1);
  const first = deliveries[0];
  const payload = webhookPayloadSchema.parse(first.body);
  assert.equal(payload.event, "lead.hot");
  assert.deepEqual(payload.data.intent, observed.intent);
  assert.equal(payload.data.view.viewedAt, visit.viewedAt.toISOString());
  assert.match(
    payload.data.followUpDraft.body,
    /Hi Asha,[\s\S]*Acme offer.*pages 2, 1/,
  );
  assert.equal(
    first.headers["X-Papermark-Signature"],
    createHmac("sha256", webhook.secret)
      .update(JSON.stringify(first.body))
      .digest("hex"),
  );
  assert.equal(new URL(first.callback).searchParams.get("eventId"), payload.id);
  assert.equal(first.deduplicationId, payload.id + "-" + firstId);
  scheduleHotLeadCheck(viewId);
  await Promise.all(work);
  assert.deepEqual(jobs, [viewId]);

  await db.documentIntentSettings.create({
    data: { documentId, threshold: 80, keyPages: [2] },
  });
  const next = await db.view.create({ data: values });
  const counts = await visitCounts(teamId, documentId, [viewId, next.id]);
  assert.equal(counts.get(viewId), 1);
  assert.equal(counts.get(next.id), 2);
  assert.equal(await dispatchHotLeadAlert(next.id), 0);
  await db.view.update({
    where: { id: next.id },
    data: { downloadedAt: new Date() },
  });
  await db.webhook.create({
    data: { ...webhook, pId: secondId, url: "https://example.invalid/two" },
  });
  rejectSecond = true;
  await assert.rejects(dispatchHotLeadAlert(next.id), /Failed to enqueue/);
  const alert = await db.hotLeadAlert.findUniqueOrThrow({
    where: { viewId: next.id },
  });
  assert.deepEqual(alert.pendingWebhookIds, [secondId]);
  assert.equal(deliveries.length, 3);
  pages = [];
  rejectSecond = false;
  assert.equal(await dispatchHotLeadAlert(next.id), 1);
  assert.equal(deliveries[3].body.id, alert.eventId);
  assert.equal(deliveries[3].body.data.intent.score, 83);
  assert.equal(deliveries[3].url, "https://example.invalid/two");
  assert.equal(await dispatchHotLeadAlert(next.id), 0);
  assert.equal(deliveries.length, 4);

  // Large requests and page boundaries must respect the same 20-visit limit.
  await db.team.update({ where: { id: teamId }, data: { plan: "free" } });
  await db.view.createMany({ data: Array.from({ length: 22 }, () => values) });
  const firstPage = await visitors({ teamId, id: documentId, limit: "100" });
  assert.equal(firstPage.data.viewsWithDuration.length, 20);
  const boundary = await visitors({
    teamId,
    id: documentId,
    page: "2",
    limit: "15",
  });
  assert.equal(boundary.data.viewsWithDuration.length, 5);
  await db.team.update({ where: { id: teamId }, data: { plan: "business" } });

  const room = await db.dataroom.create({
    data: {
      teamId,
      pId: "dr_" + randomUUID(),
      name: "Room",
      documents: { create: { documentId } },
    },
  });
  const roomLink = await db.link.create({
    data: { teamId, dataroomId: room.id, linkType: "DATAROOM_LINK" },
  });
  const roomView = await db.view.create({
    data: { ...values, linkId: roomLink.id, dataroomId: room.id },
  });
  const query = { teamId, id: documentId, dataroomId: room.id };
  await db.userTeam.update({
    where: { userId_teamId: { userId, teamId } },
    data: { role: "DATAROOM_MEMBER" },
  });
  assert.equal((await visitors(query)).code, 403);
  await db.userDataroom.create({
    data: { userId, teamId, dataroomId: room.id },
  });
  assert.equal((await visitors({ teamId, id: documentId })).code, 403);
  assert.equal(
    (await visitors({ ...query, scope: "other" })).data.totalViews,
    0,
  );
  const scoped = await visitors(query);
  assert.equal(scoped.data.viewsWithDuration.length, 1);
  assert.equal(scoped.data.viewsWithDuration[0].id, roomView.id);
  assert.equal(
    scoped.data.viewsWithDuration[0].visitIntent.intent.breakdown
      .repeatVisitPoints,
    0,
  );
  assert.equal(scoped.data.canEditIntent, false);
});
