const assert = require("node:assert/strict");
const { test } = require("node:test");
const { randomUUID } = require("node:crypto");
const { fixture } = require("./fixtures.cjs");
const route = require("../../app/api/v2/docusend_papermaker/multi-tier-virtual-data-rooms-vdr/route");
const {
  canOpenRoom,
  visibleRooms,
  clearance,
} = require("../../lib/multi-tier-vdr/access");
const {
  eventType,
  feature,
  read,
} = require("../../lib/multi-tier-vdr/operations");
const { getAllowedDataroomIds } = require("../../lib/api/rbac/entitlements");
const { enforceDataroomMemberScope } = require("../../lib/api/rbac/guard");
process.env.VDR_AUDIT_HMAC_SECRET = randomUUID();
async function call(r, status) {
  const res = await route[r.method](r);
  const body = await res.json();
  assert.equal(
    res.status,
    status,
    JSON.stringify([r.method, body.code, body.error]),
  );
  assert.equal(res.headers.get("cache-control"), "no-store");
  return body;
}
const get = (f, query = "", token = f.token) =>
  f.req(undefined, undefined, token, "GET", query);
const operation = (roomId, expectedVersion, extra = {}) => ({
  schemaVersion: 1,
  roomId,
  expectedVersion,
  ...extra,
});

test("two teams, three clearance levels, current folder authorization, freeze and deletion", async (t) => {
  const f = await fixture(t),
    other = await fixture(t),
    { db, teamId, req } = f;
  const manager = await f.person("MANAGER"),
    member = await f.person("MEMBER");
  const parent = await f.room(),
    foreign = await other.room();
  const scoped = await f.person("DATAROOM_MEMBER");
  await db.userDataroom.create({
    data: { userId: scoped.userId, teamId, dataroomId: parent.id },
  });
  const assigned = (method) =>
    getAllowedDataroomIds(scoped.userId, teamId, method);
  assert.deepEqual(await assigned(), [parent.id]);
  assert.equal(await canOpenRoom(teamId, foreign.id, "ADMIN", "GET"), false);
  assert.equal(await canOpenRoom(teamId, parent.id, "MEMBER", "PATCH"), true);
  const folder = await db.dataroomFolder.create({
    data: { dataroomId: parent.id, name: "Ledger", path: "/ledger" },
  });
  const cmd = { dataroomId: parent.id, tierLevel: "TIER_3", schemaVersion: 1 };
  assert.equal(
    (await call(req({ ...cmd, dataroomId: foreign.id }), 404)).code,
    "ROOM_NOT_FOUND",
  );
  await call(req(cmd, undefined, manager.token), 403);
  await call(req(cmd, undefined, other.token), 403);
  assert.equal(await db.vdrTierRoom.count({ where: { teamId } }), 0);
  const { target: id } = await call(req(cmd), 201);
  assert.deepEqual(await assigned(), []);
  const q = "&roomId=" + id;
  const own = await call(get(f, q), 200);
  assert.equal(own.eventType, eventType);
  assert.equal(own.schemaVersion, 1);
  assert.deepEqual(own.folders, [{ id: folder.id, name: "Ledger" }]);
  assert.ok(!("idempotencyKey" in own.room));
  for (const caller of [manager, member]) {
    await call(get(f, q + "&includeDeltas=true", caller.token), 404);
    const list = await call(get(f, "", caller.token), 200);
    assert.deepEqual(list.rooms, []);
    assert.ok(!list.available.some((r) => r.id === parent.id));
  }
  await call(get(other, q), 404);
  await call(
    other.req(
      operation(id, 1, { name: "Unrelated" }),
      undefined,
      undefined,
      "PATCH",
    ),
    404,
  );
  await call(other.req(operation(id, 1), undefined, undefined, "DELETE"), 404);
  await call(
    req(
      operation(id, 1, { tierLevel: "TIER_1" }),
      undefined,
      manager.token,
      "PATCH",
    ),
    404,
  );
  assert.equal(await canOpenRoom(teamId, parent.id, "MANAGER", "GET"), false);
  assert.equal(await canOpenRoom(teamId, parent.id, "ADMIN", "GET"), true);
  assert.equal(
    await db.dataroom.count({ where: { teamId, AND: visibleRooms("MEMBER") } }),
    0,
  );
  assert.deepEqual(clearance("invalid"), []);
  const res = {
    req: { method: "GET" },
    status(s) {
      assert.equal(s, 403);
      return this;
    },
    json(e) {
      assert.equal(e.error, "Forbidden");
    },
  };
  assert.equal(
    await enforceDataroomMemberScope({
      teamId,
      userId: member.userId,
      role: "MEMBER",
      dataroomId: parent.id,
      res,
    }),
    true,
  );
  const tierEdit = operation(id, 1, { tierLevel: "TIER_2" });
  await call(req(tierEdit, undefined, undefined, "PATCH"), 200);
  assert.equal((await call(get(f, q, manager.token), 200)).room.version, 2);
  await call(get(f, q, member.token), 404);
  await call(
    req(
      operation(id, 2, { tierLevel: "TIER_1" }),
      undefined,
      manager.token,
      "PATCH",
    ),
    403,
  );
  await call(
    req(
      operation(id, 2, { tierLevel: "TIER_3" }),
      undefined,
      manager.token,
      "PATCH",
    ),
    403,
  );
  await call(
    req(
      operation(id, 2, { action: "delta", delta: { note: "Review" } }),
      undefined,
      manager.token,
    ),
    201,
  );
  await call(
    get(f, q + "&includeCompacted=true&includeDeltas=true", manager.token),
    403,
  );
  await call(
    req(
      operation(id, 3, { tierLevel: "TIER_1" }),
      undefined,
      undefined,
      "PATCH",
    ),
    200,
  );
  assert.equal((await call(get(f, q, member.token), 200)).room.version, 4);
  assert.deepEqual(await assigned("POST"), [parent.id]);
  assert.equal(await canOpenRoom(teamId, parent.id, "MEMBER", "GET"), true);
  await call(
    req(operation(id, 4, { status: "FROZEN" }), undefined, undefined, "PATCH"),
    200,
  );
  assert.deepEqual(await assigned("POST"), []);
  assert.deepEqual(await assigned("GET"), [parent.id]);
  assert.equal(await canOpenRoom(teamId, parent.id, "ADMIN", "PATCH"), false);
  await call(
    req(operation(id, 5, { name: "No edit" }), undefined, undefined, "PATCH"),
    409,
  );
  await call(
    req(operation(id, 5, { action: "delta", delta: { note: "No edit" } })),
    409,
  );
  await call(
    req(operation(id, 5, { status: "ACTIVE" }), undefined, undefined, "PATCH"),
    200,
  );
  await call(
    req(
      operation(id, 6, { status: "ARCHIVED" }),
      undefined,
      undefined,
      "PATCH",
    ),
    200,
  );
  await call(get(f, q, manager.token), 404);
  assert.equal(await canOpenRoom(teamId, parent.id, "ADMIN", "GET"), false);
  await call(
    req(operation(id, 7, { status: "ACTIVE" }), undefined, undefined, "PATCH"),
    200,
  );
  await db.userTeam.update({
    where: { userId_teamId: { teamId, userId: manager.userId } },
    data: { blockedAt: new Date() },
  });
  await call(get(f, q, manager.token), 403);
  await db.dataroom.update({
    where: { id: parent.id },
    data: { isFrozen: true },
  });
  await call(get(f, q), 404);
  await call(req(operation(id, 8), undefined, undefined, "DELETE"), 404);
  await db.dataroom.update({
    where: { id: parent.id },
    data: { isFrozen: false },
  });
  await call(req(operation(id, 7), undefined, undefined, "DELETE"), 409);
  await call(req(operation(id, 8), undefined, undefined, "DELETE"), 200);
  assert.equal(
    await db.vdrTierDeltaSnapshot.count({ where: { roomId: id } }),
    0,
  );
  assert.equal(await db.dataroomFolder.count({ where: { id: folder.id } }), 1);
});

test("same-key races, stale edits, deterministic reconnect and compaction during reads", async (t) => {
  const f = await fixture(t),
    { req, db, teamId } = f;
  const data = {
    dataroomId: (await f.room()).id,
    tierLevel: "TIER_1",
    payload: { note: "First" },
  };
  const key = randomUUID();
  const posts = await Promise.all(
    Array.from({ length: 6 }, () => route.POST(req(data, key))),
  );
  assert.deepEqual(
    posts.map((r) => r.status).sort(),
    [200, 200, 200, 200, 200, 201],
  );
  const results = await Promise.all(posts.map((r) => r.json()));
  assert.equal(results.filter((a) => !a.replayed).length, 1);
  assert.equal(new Set(results.map((a) => a.target)).size, 1);
  const id = results[0].target,
    q = "&roomId=" + id;
  await call(req({ ...data, name: "Different" }, key), 409);
  await call(req(data, key, (await f.person()).token), 409);
  await call(req(data), 409);
  assert.equal(
    await db.vdrTierDeltaSnapshot.count({ where: { roomId: id } }),
    1,
  );
  const changes = await Promise.all(
    ["A", "B"].map((note) =>
      route.POST(
        req(
          operation(id, 1, {
            action: "delta",
            delta: { note },
            incomingLamportClock: 4,
            incomingVectorClock: { [f.userId]: 1 },
          }),
        ),
      ),
    ),
  );
  assert.deepEqual(changes.map((r) => r.status).sort(), [201, 409]);
  const changed = await call(get(f, q + "&after=1"), 200);
  assert.equal(changed.room.lamportClock, 5);
  assert.equal(changed.deltas.length, 1);
  assert.equal(changed.deltas[0].vectorClockJson[f.userId], 2);
  await call(
    req(
      operation(id, 2, {
        action: "delta",
        delta: { a: 1 },
        incomingVectorClock: { other: 9 },
      }),
    ),
    409,
  );
  await call(
    req(
      operation(id, 2, {
        action: "delta",
        delta: { a: 1 },
        incomingLamportClock: 2000,
      }),
    ),
    400,
  );
  await call(get(f, q + "&after=7"), 409);
  await call(
    req(operation(id, 2, { name: "Edited" }), undefined, undefined, "PATCH"),
    200,
  );
  const compact = operation(id, 3, { action: "compact" });
  const [compacted, ...reads] = await Promise.all([
    call(req(compact), 201),
    ...Array.from({ length: 4 }, () =>
      call(get(f, q + "&includeDeltas=true"), 200),
    ),
  ]);
  assert.equal(compacted.revision, 4);
  for (const snapshot of reads) {
    assert.equal(
      snapshot.deltas.at(-1).lamportClock,
      snapshot.room.lamportClock,
    );
    assert.equal(snapshot.deltas.length, snapshot.room.version === 3 ? 3 : 1);
  }
  const latest = await call(get(f, q + "&after=1"), 200);
  assert.equal(latest.deltas.length, 1);
  assert.deepEqual(latest.deltas[0].deltaJson, changed.room.payloadJson);
  assert.deepEqual(latest.room.payloadJson, changed.room.payloadJson);
  assert.equal(
    (await call(get(f, q + "&includeDeltas=true&includeCompacted=true"), 200))
      .deltas.length,
    4,
  );
  assert.equal((await call(req(data, key), 200)).revision, 1);
  assert.equal(
    await db.workspaceReceipt.count({ where: { teamId, feature } }),
    4,
  );
  await db.vdrTierDeltaSnapshot.update({
    where: { id: latest.deltas[0].id },
    data: { deltaJson: { bad: true } },
  });
  await call(get(f, q + "&includeDeltas=true"), 422);
  await call(req(operation(id, 4, { action: "compact" })), 422);
  await call(
    req(operation(id, 4, { name: "Tampered" }), undefined, undefined, "PATCH"),
    422,
  );
  assert.equal(
    (await db.vdrTierRoom.findUniqueOrThrow({ where: { id } })).version,
    4,
  );
});

test("database failure between head and delta rolls back the receipt, head and version, then recovers", async (t) => {
  const f = await fixture(t),
    { db, req, teamId } = f;
  const { target: id } = await call(
    req({ dataroomId: (await f.room()).id, tierLevel: "TIER_1" }),
    201,
  );
  const cmd = operation(id, 1, {
      action: "delta",
      delta: { note: "reject-delta-fixture" },
    }),
    key = randomUUID();
  await db.$executeRaw`ALTER TABLE "docusend_papermaker_f03_delta_snapshots" ADD CONSTRAINT "reject_vdr_test" CHECK (("deltaJson"->>'note') IS DISTINCT FROM 'reject-delta-fixture')`;
  try {
    const failed = await call(req(cmd, key), 503);
    assert.equal(failed.code, "OWN03_PROVIDER_UNAVAILABLE");
    assert.equal(failed.degraded_fallback_used, true);
    assert.ok(failed.correlation_id);
    const stored = await db.vdrTierRoom.findUniqueOrThrow({ where: { id } });
    assert.equal(stored.version, 1);
    assert.deepEqual(stored.payloadJson, {});
    assert.equal(
      await db.vdrTierDeltaSnapshot.count({ where: { roomId: id } }),
      1,
    );
    assert.equal(
      await db.workspaceReceipt.count({ where: { teamId, key } }),
      0,
    );
  } finally {
    await db.$executeRaw`ALTER TABLE "docusend_papermaker_f03_delta_snapshots" DROP CONSTRAINT "reject_vdr_test"`;
  }
  assert.equal((await call(req(cmd, key), 201)).revision, 2);
  const other = await fixture(t);
  const row = await db.vdrTierDeltaSnapshot.findFirstOrThrow({
    where: { roomId: id },
  });
  await assert.rejects(
    db.vdrTierDeltaSnapshot.update({
      where: { id: row.id },
      data: { teamId: other.teamId },
    }),
    { code: "P2003" },
  );
  await assert.rejects(
    db.vdrTierRoom.update({
      where: { id },
      data: { dataroomId: (await other.room()).id },
    }),
    { code: "P2003" },
  );
  await db.dataroom.delete({
    where: {
      id: (await db.vdrTierRoom.findUniqueOrThrow({ where: { id } }))
        .dataroomId,
    },
  });
  assert.equal(await db.vdrTierRoom.count({ where: { teamId } }), 0);
  assert.equal(
    await db.vdrTierDeltaSnapshot.count({ where: { roomId: id } }),
    0,
  );
});

test("bounded v1 requests, shared breaker, active membership and storage-independent recovery", async (t) => {
  const f = await fixture(t),
    { db, teamId, req } = f;
  const body = { dataroomId: (await f.room()).id, tierLevel: "TIER_2" };
  const invalid = [
    { schemaVersion: 2 },
    { wrong: 1 },
    { tierLevel: "TIER_8" },
    { payload: JSON.parse('{"__proto__":{"bad":1}}') },
    { payload: { bad: "a".repeat(17000) } },
    {
      payload: {
        obj: { b: { c: { d: { e: { f: { g: { h: { i: {} } } } } } } } },
      },
    },
  ];
  for (const command of invalid) await call(req({ ...body, ...command }), 400);
  await call(req(body, "short"), 400);
  await call(get(f, "&after=1"), 400);
  await call(get(f, "&schemaVersion=2"), 400);
  await call(req({ ...body, name: "X".repeat(33000) }), 413);
  await call(
    req(body, undefined, undefined, "POST", "", {
      origin: "https://unrelated.example.invalid",
    }),
    403,
  );
  const secret = process.env.VDR_AUDIT_HMAC_SECRET;
  try {
    delete process.env.VDR_AUDIT_HMAC_SECRET;
    for (let n = 0; n < 5; n++) await call(req(body), 503);
  } finally {
    process.env.VDR_AUDIT_HMAC_SECRET = secret;
  }
  const start = performance.now();
  assert.equal((await call(get(f), 503)).retryable, true);
  assert.ok(performance.now() - start < 500);
  assert.equal(await db.workspaceReceipt.count({ where: { teamId } }), 0);
  const other = await fixture(t);
  assert.deepEqual((await call(get(other), 200)).rooms, []);
  await db.vdrSyncCircuit.update({
    where: { teamId },
    data: { retryAt: new Date(Date.now() - 1000) },
  });
  await call(req(body), 201);
  assert.equal(await db.vdrSyncCircuit.count({ where: { teamId } }), 0);
  await db.workspaceWindow.update({
    where: { teamId_feature: { teamId, feature } },
    data: { count: 120, start: new Date() },
  });
  await call(get(f), 429);
});

test(
  "fifty authenticated binary subscribers see only committed invalidations, catch up and lose access on revocation",
  { timeout: 30000 },
  async (t) => {
    const WebSocket = require("ws");
    const { once } = require("node:events");
    const { start } = require("../../workers/vdr-stream.cjs");
    const f = await fixture(t),
      { db, teamId, userId, req } = f;
    const member = await f.person("MEMBER");
    const other = await fixture(t);
    const original = process.env.VDR_STREAM_ENABLED;
    process.env.VDR_STREAM_ENABLED = "true";
    t.after(() => {
      if (original === undefined) delete process.env.VDR_STREAM_ENABLED;
      else process.env.VDR_STREAM_ENABLED = original;
    });
    const server = await start(0);
    t.after(() => server.close());
    const url = "ws://127.0.0.1:" + server.port + "/_vdr/stream";
    const http = "http://127.0.0.1:" + server.port;
    assert.equal((await fetch(http + "/healthz")).status, 204);
    assert.equal((await fetch(http + "/")).status, 404);
    const badOrigin = new WebSocket(url, {
      origin: "https://wrong.example.invalid",
    });
    await once(badOrigin, "error");
    async function ticket(actor = f, tenant = teamId, role = "ADMIN") {
      return (
        await db.$transaction((tx) =>
          read(
            {
              tx,
              teamId: tenant,
              userId: actor.userId,
              role,
              authMethod: "session",
            },
            {},
          ),
        )
      ).streamTicket;
    }
    const connect = async (value, expectReady = true) => {
      const ws = new WebSocket(url, { origin: process.env.NEXTAUTH_URL });
      await once(ws, "open");
      const received = once(ws, expectReady ? "message" : "close");
      ws.send(Buffer.from(value));
      const [data, binary] = await received;
      if (expectReady) {
        assert.equal(binary, true);
        assert.deepEqual(JSON.parse(data.toString()), {
          schemaVersion: 1,
          event: "ready",
        });
      } else assert.equal(data, 1008);
      return ws;
    };
    await connect("bad.frame", false);
    const token = await ticket();
    const sockets = [await connect(token)];
    await connect(token, false);
    for (let i = 1; i < 50; i++) sockets.push(await connect(await ticket()));
    const excluded = [
      await connect(await ticket(member, teamId, "MEMBER")),
      await connect(await ticket(other, other.teamId)),
    ];
    let others = 0;
    for (const socket of excluded) socket.on("message", () => others++);
    const signals = () =>
      sockets.map((ws) =>
        once(ws, "message").then(([b, binary]) => {
          const end = performance.now();
          assert.equal(binary, true);
          assert.deepEqual(JSON.parse(b.toString()), {
            event: "refresh",
            schemaVersion: 1,
          });
          return end;
        }),
      );
    const dataroomId = (await f.room()).id;
    const ready = signals();
    const { target: id } = await call(
      req({ dataroomId, tierLevel: "TIER_3" }),
      201,
    );
    await Promise.all(ready);
    const elapsed = [];
    const reconnect = [];
    for (let i = 1; i <= 5; i++) {
      const times = signals(),
        start = performance.now();
      await call(
        req(operation(id, i, { action: "delta", delta: { index: i } })),
        201,
      );
      elapsed.push(...(await Promise.all(times)).map((end) => end - start));
      const resumed = performance.now();
      const snapshot = await call(get(f, "&roomId=" + id + "&after=" + i), 200);
      reconnect.push(performance.now() - resumed);
      assert.equal(snapshot.deltas.length, 1);
      assert.equal(snapshot.deltas[0].deltaJson.index, i);
    }
    const p95 = (v) => v.sort((a, b) => a - b)[Math.ceil(v.length * 0.95) - 1];
    t.diagnostic(
      "50 sockets · request to binary notification p95 " +
        p95(elapsed).toFixed(2) +
        "ms · delta catch-up p95 " +
        p95(reconnect).toFixed(2) +
        "ms",
    );
    assert.equal(others, 0);
    const closed = once(sockets[0], "close");
    await db.userTeam.update({
      where: { userId_teamId: { teamId, userId } },
      data: { blockedAt: new Date() },
    });
    const admin = await f.person();
    await call(
      req(operation(id, 6, { name: "Final" }), undefined, admin.token, "PATCH"),
      200,
    );
    assert.equal((await closed)[0], 1008);
    assert.equal(others, 0);
  },
);
