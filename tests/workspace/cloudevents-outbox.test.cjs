const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { fixture } = require("./fixtures.cjs");
const api = require("../../app/api/v2/docusend_papermaker/cloudevents-outbox/route");
const alias = require("../../app/api/v2/docusend_papermaker/r03-cloudevents-durable-workflow-bridge/route");
async function call(request, status, route = api) {
  const res = await route[request.method](request);
  const value = await res.json();
  assert.equal(res.status, status, JSON.stringify(value.error || {}));
  assert.match(res.headers.get("cache-control"), /no-store/);
  return value;
}
test("both registered routes enforce tenant scope, role and live membership", async (t) => {
  const f = await fixture(t),
    other = await fixture(t);
  await call(f.req(undefined, undefined, other.token), 403, alias);
  await call(f.req({}, undefined, (await f.person("MEMBER")).token), 403);
  await call(
    f.req({}, undefined, f.token, "POST", "", { "x-actor-id": "guess" }),
    403,
  );
  await f.db.userTeam.update({
    where: { userId_teamId: { userId: f.userId, teamId: f.teamId } },
    data: { blockedAt: new Date() },
  });
  await call(f.req(), 403);
  assert.equal(
    await f.db.workspaceReceipt.count({ where: { teamId: f.teamId } }),
    0,
  );
});

const { deliverOne } = require("../../lib/cloudevents-outbox/operations");
const {
  PrismaUsageMeteringRepository,
} = require("../../lib/usage-metering/prisma-repository");
const { createHmac } = require("node:crypto");
const config = [
  { name: "notify", url: "https://notify.example.invalid/" },
  { name: "crm", url: "https://crm.example.invalid/" },
];
const secret = randomUUID();
test("publishing and metering commit together, stale leases and selective replay preserve consumer identities", async (t) => {
  const { db, teamId, userId, req } = await fixture(t);
  process.env.DOCUSEND_CLOUDEVENTS_SIGNING_SECRET = secret;
  const doc = await db.document.create({
    data: {
      teamId,
      ownerId: userId,
      name: "Report",
      type: "pdf",
      file: "a.pdf",
      versions: {
        create: {
          versionNumber: 1,
          isPrimary: true,
          file: "a.pdf",
          fileSize: 200,
          type: "pdf",
        },
      },
    },
  });
  const data = {
    teamId,
    actorUserId: userId,
    link: { documentId: doc.id, name: "Investor", fileSizeBytes: 200 },
    increments: [{ metric: "links", delta: 1, idempotencyKey: randomUUID() }],
  };
  const repo = new PrismaUsageMeteringRepository(db);
  process.env.DOCUSEND_WORKFLOW_TARGETS = JSON.stringify([
    config[0],
    config[0],
  ]);
  await assert.rejects(
    repo.recordUsageAndIncrement(data),
    /DUPLICATE_CONSUMER/,
  );
  process.env.DOCUSEND_WORKFLOW_TARGETS = JSON.stringify([
    config[0],
    { name: "second", url: "https://NOTIFY.example.invalid:443/path/.." },
  ]);
  await assert.rejects(
    repo.recordUsageAndIncrement(data),
    /DUPLICATE_CONSUMER/,
  );
  assert.equal(await db.cloudEventsOutbox.count({ where: { teamId } }), 0);
  assert.equal(await db.link.count({ where: { teamId } }), 0);
  assert.equal(await db.usageMeterEvent.count({ where: { teamId } }), 0);
  process.env.DOCUSEND_WORKFLOW_TARGETS = JSON.stringify(config);
  const published = await repo.recordUsageAndIncrement(data);
  const replay = await repo.recordUsageAndIncrement(data);
  assert.equal(replay.linkId, published.linkId);
  const [event] = await db.cloudEventsOutbox.findMany({ where: { teamId } });
  assert.equal(await db.cloudEventsOutbox.count({ where: { teamId } }), 1);
  let time = Date.now() + 1000;
  const requests = [];
  const transport = async (url, opts) => {
    const body = JSON.parse(opts.body);
    assert.equal(body.id, event.id);
    assert.equal(body.data.linkId, published.linkId);
    assert.equal(body.specversion, "1.0");
    assert.equal(
      body.type,
      "com.signet.r35.r03_cloudevents_durable_workflow_bridge.v1",
    );
    assert.equal(body.source, "/teams/" + teamId);
    assert.equal(body.subject, "links/" + published.linkId);
    assert.equal(body.data.teamId, teamId);
    assert.equal(body.data.actor, userId);
    assert.equal(body.data.trace, event.id);
    assert.equal(opts.redirect, "error");
    assert.equal(
      opts.headers["X-DocuSend-Signature"],
      createHmac("sha256", secret).update(opts.body).digest("hex"),
    );
    requests.push(opts.headers["Idempotency-Key"]);
    if (url.includes("crm")) throw new Error("down");
    return new Response("accepted");
  };
  const work = () => deliverOne(new Date(time), transport);
  await Promise.all([work(), work()]);
  await work();
  assert.equal(requests.length, 2);
  assert.equal(await work(), false);
  const where = { eventId_consumer: { eventId: event.id, consumer: "crm" } };
  await db.outboxDelivery.update({
    where,
    data: { status: "IN_FLIGHT", lease: "lost" },
  });
  time += 60000;
  await work();
  time += 60000;
  await work();
  assert.equal(new Set(requests).size, 2);
  const current = (await call(req(), 200)).items[0];
  assert.equal(current.status, "DEAD_LETTER");
  await call(
    req({ id: event.id, version: 1 }, undefined, undefined, "PATCH"),
    409,
  );
  await call(
    req(
      { id: event.id, version: current.version },
      undefined,
      undefined,
      "PATCH",
    ),
    200,
  );
  await deliverOne(new Date(time), async (url, opts) => {
    requests.push(opts.headers["Idempotency-Key"]);
    return new Response(null, { status: 204 });
  });
  assert.equal((await call(req(), 200)).items[0].status, "DELIVERED");
  assert.equal(requests.filter((k) => k === event.id + ":notify").length, 1);
  assert.equal(requests.filter((k) => k === event.id + ":crm").length, 4);
  await call(req({ linkId: "missing" }), 404);
  await call(req({}, undefined, undefined, "DELETE"), 405);
  const ack = await call(req({ linkId: published.linkId }), 201);
  await db.cloudEventsOutbox.update({
    where: { id: ack.target },
    data: { subject: "changed" },
  });
  await deliverOne(new Date(time), transport);
  assert.equal(requests.length, 5);
  assert.equal(
    (await db.cloudEventsOutbox.findUnique({ where: { id: ack.target } }))
      .status,
    "DEAD_LETTER",
  );
});

test("versioned publication rejects expired links and recovers with the same key after a configuration outage", async (t) => {
  const { db, teamId, userId, req } = await fixture(t);
  const doc = await db.document.create({
    data: {
      teamId,
      ownerId: userId,
      name: "Review",
      type: "pdf",
      file: "review.pdf",
    },
  });
  const link = await db.link.create({
    data: {
      teamId,
      documentId: doc.id,
      ownerId: userId,
      expiresAt: new Date(0),
    },
  });
  const oldTargets = process.env.DOCUSEND_WORKFLOW_TARGETS;
  const oldSecret = process.env.DOCUSEND_CLOUDEVENTS_SIGNING_SECRET;
  t.after(() => {
    if (oldTargets === undefined) delete process.env.DOCUSEND_WORKFLOW_TARGETS;
    else process.env.DOCUSEND_WORKFLOW_TARGETS = oldTargets;
    if (oldSecret === undefined)
      delete process.env.DOCUSEND_CLOUDEVENTS_SIGNING_SECRET;
    else process.env.DOCUSEND_CLOUDEVENTS_SIGNING_SECRET = oldSecret;
  });
  process.env.DOCUSEND_CLOUDEVENTS_SIGNING_SECRET = secret;
  process.env.DOCUSEND_WORKFLOW_TARGETS = JSON.stringify(config);
  const key = randomUUID();
  const send = (schemaVersion = 1) =>
    req({ linkId: link.id, schemaVersion }, key);
  await call(send(2), 400, alias);
  await call(send(), 404);
  assert.equal((await call(req(), 200)).links.length, 0);
  await db.link.update({ where: { id: link.id }, data: { expiresAt: null } });
  process.env.DOCUSEND_WORKFLOW_TARGETS = JSON.stringify([
    { name: "crm", url: "http://invalid.test" },
  ]);
  const failure = await call(send(), 503, alias);
  assert.equal(failure.error.code, "OWN05_PROVIDER_UNAVAILABLE");
  assert.equal(failure.error.degraded_fallback_used, true);
  assert.equal(failure.fallback.delivery, "UNCONFIRMED");
  assert.equal(await db.cloudEventsOutbox.count({ where: { teamId } }), 0);
  assert.equal(await db.workspaceReceipt.count({ where: { teamId, key } }), 0);
  // Fetch strips even an empty fragment. Neither URL may create a second
  // delivery to the same HTTP request target under another consumer name.
  for (const fragment of ["#", "#section"]) {
    process.env.DOCUSEND_WORKFLOW_TARGETS = JSON.stringify([
      config[0],
      { name: "alias", url: config[0].url + fragment },
    ]);
    const result = await call(send(), 503, alias);
    assert.equal(result.error.code, "OWN05_PROVIDER_UNAVAILABLE");
    assert.equal(await db.cloudEventsOutbox.count({ where: { teamId } }), 0);
    assert.equal(
      await db.workspaceReceipt.count({ where: { teamId, key } }),
      0,
    );
  }
  process.env.DOCUSEND_WORKFLOW_TARGETS = JSON.stringify(config);
  const ack = await call(send(), 201, alias);
  assert.equal((await call(send(), 200)).target, ack.target);
  assert.equal(
    await db.outboxDelivery.count({ where: { eventId: ack.target } }),
    2,
  );
  const { publishLink } = require("../../lib/cloudevents-outbox/operations");
  const times = [];
  for (let i = 0; i < 5; i++) {
    await db.$transaction(async (tx) => {
      const start = performance.now();
      await publishLink(tx, teamId, userId, link.id, randomUUID());
      times.push(performance.now() - start);
    });
  }
  times.sort((a, b) => a - b);
  console.log("Enqueue median ms", times[2]);
  assert.ok(times[2] < 50, "Median enqueue time must be under 50 ms");
});
