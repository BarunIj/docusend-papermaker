const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture, request, exercise } = require("./exercise.cjs");
const api = require("../../app/api/v2/docusend_papermaker/granular-rebac/route");
const alias = require("../../app/api/v2/docusend_papermaker/granular-folder-file-rebac-r22/route");

test("managed permissions reach the viewer and parent denial, moved items, loops and stale tokens fail closed", async (t) => {
  const f = await fixture(t),
    { db, teamId, req } = f,
    room = await f.room(),
    dataroomId = room.id;
  const { id: groupId } = await db.viewerGroup.create({
    data: { name: "Bid", teamId, dataroomId },
  });
  const folder = await db.dataroomFolder.create({
    data: { dataroomId, name: "Terms", path: "/Terms" },
  });
  const doc = await db.document.create({
    data: { name: "Offer", file: "a", ownerId: f.userId, type: "pdf", teamId },
  });
  const file = await db.dataroomDocument.create({
    data: { dataroomId, documentId: doc.id, folderId: folder.id },
  });
  const read = async () => await request(api, req(), 200);
  const command = async (relation, resourceId = folder.id) => ({
    relation,
    resourceId,
    groupId,
    token: (await read()).token,
  });
  const controls = () =>
    db.viewerGroupAccessControls.findMany({ where: { groupId } });
  const cmd = await command("VIEW");
  await request(api, req({ ...cmd, groupId: "foreign" }), 404);
  const id = await exercise(t, f, api, alias, cmd, controls);
  const { deliver, replay } = require("../../workers/rebac-outbox.cjs");
  const { createHmac } = require("node:crypto");
  const other = await fixture(t);
  const delivery = (await read()).delivery;
  assert.ok(delivery);
  const status = (client) =>
    client.req(
      undefined,
      undefined,
      client.token,
      "GET",
      "&delivery=" + delivery,
      { accept: "text/event-stream" },
    );
  await request(api, status(other), 404);
  const progress = await alias.GET(status(f));
  assert.match(progress.headers.get("content-type"), /event-stream/);
  const reader = progress.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /queued/);
  await reader.cancel();
  const access = { userId_teamId: { teamId, userId: f.userId } };
  const restricted = (await api.GET(status(f))).body.getReader();
  assert.match(
    new TextDecoder().decode((await restricted.read()).value),
    /queued/,
  );
  await db.userTeam.update({ where: access, data: { blockedAt: new Date() } });
  try {
    const next = await restricted.read();
    assert.equal(next.done, true);
    assert.equal(next.value, undefined);
  } finally {
    await db.userTeam.update({ where: access, data: { blockedAt: null } });
  }
  assert.equal(
    (
      await request(
        api,
        f.req(undefined, undefined, f.token, "GET", "&delivery=" + delivery),
        200,
      )
    ).status,
    "queued",
  );
  assert.equal(await db.granularRebacDelivery.count({ where: { teamId } }), 1);
  let time = Date.now() + 1000;
  const secret = "q".repeat(32);
  const applied = new Set();
  let calls = 0;
  const cfg = {
    teamId,
    url: "https://delivery.invalid/events",
    secret,
    now: () => time,
    send: async (url, init) => {
      calls++;
      assert.equal(String(url), "https://delivery.invalid/events");
      assert.equal(init.redirect, "error");
      assert.equal(
        init.headers["x-rebac-signature"],
        createHmac("sha256", secret)
          .update(init.headers["x-rebac-timestamp"] + "." + init.body)
          .digest("hex"),
      );
      const events = JSON.parse(init.body);
      assert.equal(
        events[0].type,
        "com.signet.r35.granular_folder_file_rebac_r22.v1",
      );
      assert.equal(events[0].data.teamId, teamId);
      for (const ev of events) applied.add(ev.id);
      if (calls === 1) throw Error("Lost ACK after applying event");
      return new Response(null, {
        status: 204,
        headers: { "x-rebac-receipt": init.headers["idempotency-key"] },
      });
    },
  };
  await assert.rejects(
    deliver(db, { ...cfg, url: "http://unsafe.invalid" }),
    /Invalid/,
  );
  assert.equal(await deliver(db, { ...cfg, teamId: other.teamId }), 0);
  await assert.rejects(deliver(db, cfg), /unacknowledged/);
  assert.equal(await deliver(db, cfg), 0);
  time += 4000;
  const counts = await Promise.all([deliver(db, cfg), deliver(db, cfg)]);
  assert.equal(counts[0] + counts[1], 1);
  assert.equal(calls, 2);
  assert.deepEqual([...applied], [delivery]);
  assert.match(await (await api.GET(status(f))).text(), /delivered/);
  assert.equal(await replay(db, teamId, delivery), 0);

  assert.equal((await controls()).length, 2);
  await request(api, req({ ...cmd, relation: "DOWNLOAD" }), 409);
  const change = async (version, relation) =>
    req(
      { ...(await command(relation)), id, version },
      undefined,
      f.token,
      "PATCH",
    );
  await request(api, await change(1, "DENY"), 200);
  assert.equal((await controls()).length, 0);
  assert.equal(
    (await request(api, req(await command("VIEW", file.id)), 409)).error.code,
    "ANCESTOR_DENIED",
  );
  await request(api, await change(1, "VIEW"), 409);
  await request(api, await change(2, "DOWNLOAD"), 200);
  assert.ok((await controls()).find((r) => r.itemId === file.id).canDownload);
  await db.dataroomDocument.update({
    where: { id: file.id },
    data: { folderId: null },
  });
  assert.deepEqual(await controls(), []);
  assert.ok((await read()).stale);
  await request(api, await change(3, "VIEW"), 409);
  await request(
    api,
    req(
      { id, version: 3, groupId, token: (await read()).token },
      undefined,
      f.token,
      "DELETE",
    ),
    200,
  );
  assert.deepEqual((await read()).rules, []);
  await db.viewerGroupAccessControls.create({
    data: { groupId, itemId: file.id, itemType: "DATAROOM_DOCUMENT" },
  });
  await request(api, req(await command("VIEW")), 409);
  assert.equal((await controls()).length, 1);
  await db.dataroomFolder.update({
    where: { id: folder.id },
    data: { parentId: folder.id },
  });
  await request(api, req(), 409);
  await db.dataroomFolder.update({
    where: { id: folder.id },
    data: { parentId: null },
  });
});
test("compatibility verifier and compound filters on the original policy adapter", async (t) => {
  const { teamId, userId, db } = await fixture(t);
  const lib = require("../../lib/granular-rebac");
  const repo = new lib.PrismaGranularRebacRepository();
  const data = {
    teamId,
    resourceId: "file",
    principalId: "group",
    resourceType: "FILE",
    relation: "VIEWER",
    permissionMask: 1,
    status: "ACTIVE",
    version: 1,
    idempotencyKey: "one",
    createdByUserId: userId,
    payloadJson: { a: [1, null] },
  };
  process.env.DOCUSEND_REBAC_SIGNING_SECRET =
    process.env.WORKSPACE_EVIDENCE_SECRET;
  const checksum = lib.computePolicyAuditChecksum(data);
  assert.ok(lib.verifyPolicyAuditChecksum(data, checksum));
  assert.ok(!lib.verifyPolicyAuditChecksum(data, "bad"));
  assert.ok(!lib.verifyPolicyAuditChecksum(data, null));
  const { id } = await repo.create({ ...data, auditChecksum: checksum });
  assert.equal((await repo.list({ ...data, id })).length, 1);
  assert.equal((await repo.findByIdempotencyKey(teamId, "one")).id, id);
  assert.equal(
    (await repo.findForEvaluation({ ...data, parentFolderId: "folder" }))
      .length,
    1,
  );
  assert.equal(await repo.delete(teamId, id, 0), null);
  assert.ok(await repo.delete(teamId, id, 1));
  assert.equal(await db.granularRebacPolicy.count({ where: { teamId } }), 0);
});

async function deliveryFixture(t) {
  const { sealed } = require("../../lib/workspace-operations/proof");
  const { randomUUID } = require("node:crypto");
  const { teamId, userId, db } = await fixture(t);
  const policyKey = randomUUID();
  const policy = await db.granularRebacPolicy.create({
    data: {
      teamId,
      idempotencyKey: policyKey,
      resourceType: "FOLDER",
      resourceId: randomUUID(),
      principalId: randomUUID(),
      relation: "VIEW",
      permissionMask: 1,
      payloadJson: {},
      auditChecksum: "fixture",
      createdByUserId: userId,
    },
  });
  function notice(revision) {
    return sealed("rebac-notice", {
      id: randomUUID(),
      teamId,
      policyKey,
      target: policy.id,
      revision,
      actorId: userId,
      trace: randomUUID(),
    });
  }
  return { db, teamId, notice };
}

test("a lost acknowledgement keeps its batch key when a new policy revision arrives", async (t) => {
  const { deliver } = require("../../workers/rebac-outbox.cjs");
  const { db, teamId, notice } = await deliveryFixture(t);
  const q = db.granularRebacDelivery;
  await q.createMany({ data: [notice(1), notice(2)] });
  let clock = Date.now() + 5000;
  const calls = [],
    effects = [],
    seen = new Set();
  const config = {
    teamId,
    url: "https://receiver.invalid/events",
    secret: "v".repeat(32),
    now: () => clock,
    send: async (_url, init) => {
      const key = init.headers["idempotency-key"];
      calls.push({ key, body: init.body });
      if (!seen.has(key)) {
        effects.push(...JSON.parse(init.body).map((e) => e.data.revision));
        seen.add(key);
      }
      if (calls.length === 1) throw Error("lost response");
      return new Response(null, {
        status: 204,
        headers: { "x-rebac-receipt": key },
      });
    },
  };
  await assert.rejects(deliver(db, config), /unacknowledged/);
  await q.create({ data: notice(3) });
  assert.equal(await deliver(db, config), 0);
  clock += 5000;
  assert.equal(await deliver(db, config), 3);
  assert.deepEqual(calls[1], calls[0]);
  assert.notEqual(calls[2].key, calls[0].key);
  assert.deepEqual(effects, [1, 2, 3]);
  const rows = await q.findMany({ where: { teamId }, orderBy: { seq: "asc" } });
  assert.deepEqual(
    rows.map((r) => r.attempts),
    [2, 2, 1],
  );
  assert.deepEqual(
    rows.map((r) => r.receipt),
    [calls[0].key, calls[0].key, calls[2].key],
  );
});

test("a late or partial lease acknowledgement cannot commit part of a batch", async (t) => {
  const { deliver } = require("../../workers/rebac-outbox.cjs");
  const { db, teamId, notice } = await deliveryFixture(t);
  const q = db.granularRebacDelivery;
  const first = notice(1),
    second = notice(2);
  await q.createMany({ data: [first, second] });
  let clock = Date.now() + 5000;
  const config = {
    teamId,
    url: "https://receiver.invalid/events",
    secret: "v".repeat(32),
    now: () => clock,
    send: async (_url, init) => {
      clock += 30001;
      return new Response(null, {
        status: 204,
        headers: { "x-rebac-receipt": init.headers["idempotency-key"] },
      });
    },
  };
  await assert.rejects(deliver(db, config), /Lease expired/);
  assert.equal(await q.count({ where: { teamId, receipt: null } }), 2);
  await assert.rejects(
    deliver(db, {
      ...config,
      send: async (_url, init) => {
        await q.update({
          where: { id: second.id },
          data: { lease: "new-owner" },
        });
        return new Response(null, {
          status: 204,
          headers: { "x-rebac-receipt": init.headers["idempotency-key"] },
        });
      },
    }),
    /Lease expired/,
  );
  assert.equal(await q.count({ where: { teamId, receipt: null } }), 2);
  assert.equal(
    (await q.findUniqueOrThrow({ where: { id: second.id } })).lease,
    "new-owner",
  );
});

test("durable ACL delivery sustains the scheduled target and supports controlled dead-letter replay", async (t) => {
  const { deliver, replay } = require("../../workers/rebac-outbox.cjs");
  const { db, teamId, notice } = await deliveryFixture(t);
  const probe = notice(1);
  const q = db.granularRebacDelivery;
  await q.create({ data: { ...probe, attempts: 7 } });
  let now = Date.now() + 5000;
  const cfg = {
    teamId,
    url: "https://receiver.invalid/outbox",
    secret: "f".repeat(32),
    now: () => now,
    send: async () => new Response(null, { status: 200 }),
  };
  await assert.rejects(deliver(db, cfg), /unacknowledged/);
  assert.ok((await q.findUnique({ where: { id: probe.id } })).deadAt);
  assert.equal(await replay(db, "other", probe.id), 0);
  assert.equal(await replay(db, teamId, probe.id), 1);
  await q.update({
    where: { id: probe.id },
    data: { lease: "expired", nextAt: new Date(0) },
  });
  const consumed = new Set();
  let maximum = 0;
  const target = {
    ...cfg,
    send: async (_url, init) => {
      const events = JSON.parse(init.body);
      assert.ok(events.length <= 500);
      for (const e of events) consumed.add(e.id);
      return new Response(null, {
        status: 204,
        headers: { "x-rebac-receipt": init.headers["idempotency-key"] },
      });
    },
  };
  assert.equal(await deliver(db, target), 1);
  const exhausted = notice(10002);
  await q.create({
    data: {
      ...exhausted,
      attempts: 8,
      lease: "lost-after-send",
      nextAt: new Date(0),
    },
  });
  assert.equal(await deliver(db, target), 0);
  assert.ok(
    (await q.findUniqueOrThrow({ where: { id: exhausted.id } })).deadAt,
  );
  assert.equal(await replay(db, undefined, exhausted.id), 0);
  assert.equal(await replay(db, teamId, undefined), 0);
  assert.equal(await replay(db, teamId, exhausted.id), 1);
  await q.update({ where: { id: exhausted.id }, data: { trace: "modified" } });
  await assert.rejects(deliver(db, target), /unacknowledged/);
  assert.ok(!consumed.has(exhausted.id));
  await q.delete({ where: { id: exhausted.id } });
  const start = performance.now();
  for (let batch = 0; batch < 20; batch++) {
    const data = Array.from({ length: 500 }, (_, i) =>
      notice(batch * 500 + i + 2),
    );
    await q.createMany({ data });
    now = Date.now() + 1000;
    const at = performance.now();
    assert.equal(await deliver(db, target), 500);
    maximum = Math.max(maximum, performance.now() - at);
  }
  const elapsed = performance.now() - start;
  assert.equal(consumed.size, 10001);
  assert.ok(
    elapsed < 60000,
    "Ten thousand notices must finish in under one minute",
  );
  assert.ok(
    maximum < 1500,
    "Each ready batch must dispatch within 1.5 seconds",
  );
  console.log("10000 committed invalidations, ms", { elapsed, maximum });
});

test("returning a moved file never resurrects withdrawn permissions during rule cleanup", async (t) => {
  const f = await fixture(t);
  const { db, teamId } = f,
    dataroomId = (await f.room()).id;
  const { id: groupId } = await db.viewerGroup.create({
    data: { name: "Review", teamId, dataroomId },
  });
  const folder = await db.dataroomFolder.create({
    data: { dataroomId, name: "Reports", path: "/Reports" },
  });
  const doc = await db.document.create({
    data: {
      teamId,
      ownerId: f.userId,
      name: "Budget",
      type: "pdf",
      file: "budget.pdf",
    },
  });
  const file = await db.dataroomDocument.create({
    data: { dataroomId, documentId: doc.id, folderId: folder.id },
  });
  const read = () => request(api, f.req(), 200);
  const controls = () =>
    db.viewerGroupAccessControls.findMany({ where: { groupId } });
  const apply = async (resourceId, relation) =>
    request(
      api,
      f.req({ groupId, token: (await read()).token, resourceId, relation }),
      201,
    );
  const remove = async (id) =>
    request(
      api,
      f.req(
        { groupId, token: (await read()).token, id, version: 1 },
        undefined,
        f.token,
        "DELETE",
      ),
      200,
    );
  const root = await apply(folder.id, "VIEW");
  const child = await apply(file.id, "DOWNLOAD");
  assert.equal((await read()).stale, false);
  assert.equal((await controls()).length, 2);
  const move = (folderId) =>
    db.dataroomDocument.update({ where: { id: file.id }, data: { folderId } });
  await move(null);
  await move(folder.id);
  assert.deepEqual(await controls(), []);
  const restored = await read();
  assert.equal(restored.stale, true);
  assert.ok(restored.items.every((i) => i.effective === "DENY"));
  await request(
    api,
    f.req(
      {
        groupId,
        token: restored.token,
        id: child.target,
        version: 1,
        resourceId: file.id,
        relation: "VIEW",
      },
      undefined,
      f.token,
      "PATCH",
    ),
    409,
  );
  await remove(child.target);
  assert.deepEqual(await controls(), []);
  assert.equal((await read()).stale, true);
  await remove(root.target);
  assert.equal((await read()).stale, false);
  await apply(folder.id, "DOWNLOAD");
  assert.equal((await controls()).length, 2);
  await db.viewerGroupAccessControls.updateMany({
    where: { groupId, itemId: file.id },
    data: { canDownload: false },
  });
  const changed = await read();
  assert.equal(changed.stale, true);
  assert.ok(changed.items.every((i) => i.effective === "DENY"));
});

test("a degraded policy pool denies access in under 500 ms without issuing a grant or receipt", async (t) => {
  const f = await fixture(t);
  const { db, teamId, req } = f;
  const where = { teamId, feature: "granular-rebac" };
  await request(api, req(), 200);
  await db.workspaceWindow.updateMany({
    where,
    data: { resumeAt: new Date(Date.now() + 15000) },
  });
  const key = crypto.randomUUID();
  const start = performance.now();
  const first = await request(alias, req({ relation: "VIEW" }, key), 503);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 500, "Fallback exceeded 500 ms");
  console.log("Policy fallback ms", elapsed);
  assert.equal(first.error.code, "OWN03_PROVIDER_UNAVAILABLE");
  assert.equal(first.error.degraded_fallback_used, true);
  assert.equal(first.error.retryable, true);
  assert.match(first.error.correlation_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(first.fallback, { canView: false, canDownload: false });
  const second = await request(api, req(), 503);
  assert.deepEqual(second.fallback, first.fallback);
  assert.notEqual(second.error.correlation_id, first.error.correlation_id);
  assert.equal(
    await db.workspaceReceipt.count({ where: { ...where, key } }),
    0,
  );
  assert.equal(await db.granularRebacDelivery.count({ where: { teamId } }), 0);
  assert.equal(await db.granularRebacPolicy.count({ where: { teamId } }), 0);
  await request(alias, req(undefined, undefined, "bad"), 401);
  const other = await fixture(t);
  await request(api, other.req(), 200);
  await db.workspaceWindow.updateMany({ where, data: { resumeAt: null } });
  const recovered = await request(alias, req(), 200);
  assert.equal(recovered.fallback, undefined);
});
