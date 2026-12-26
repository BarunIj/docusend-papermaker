const { fixture } = require("./fixtures.cjs");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { z } = require("zod");
const { EnvConfigError } = require("../../lib/api/v2/docusend-env");
const {
  workspaceEndpoint,
  OperationError,
} = require("../../lib/workspace-operations/endpoint");

const route = workspaceEndpoint({
  feature: "operations",
  read: async ({ teamId, tx }) =>
    tx.team.findUnique({ where: { id: teamId }, select: { name: true } }),
  write: async ({ teamId, tx }, body) => {
    const { name } = z.object({ name: z.string() }).strict().parse(body);
    await tx.team.update({ where: { id: teamId }, data: { name } });
    if (name === "rollback") throw Error("private detail");
    if (name === "config") throw new EnvConfigError("internal secret");
    if (name === "conflict") throw new OperationError(409, "STALE");
    return { target: teamId, revision: 1 };
  },
});
test("two identical writes commit once and conflict on changed input or actor", async (t) => {
  const f = await fixture(t);
  const key = "a-request-id",
    body = { name: "Updated" };
  const responses = await Promise.all(
    Array.from({ length: 5 }, () => route(f.req(body, key))),
  );
  assert.deepEqual(
    responses.map((r) => r.status).sort(),
    [200, 200, 200, 200, 201],
  );
  assert.equal(
    await f.db.workspaceReceipt.count({ where: { teamId: f.teamId } }),
    1,
  );
  assert.equal((await route(f.req({ name: "Different" }, key))).status, 409);
  assert.equal(
    (await route(f.req(body, key, (await f.person()).token))).status,
    409,
  );
  for (const [name, status] of [
    ["rollback", 503],
    ["config", 503],
    ["conflict", 409],
  ]) {
    const response = await route(f.req({ name }));
    assert.equal(response.status, status);
    assert.doesNotMatch(await response.text(), /secret|private detail/);
  }
  assert.deepEqual(await (await route(f.req())).json(), body);
  assert.equal(
    await f.db.workspaceReceipt.count({ where: { teamId: f.teamId } }),
    1,
  );
});
test("rejects untrusted envelopes, stale actors and oversized streams before business writes", async (t) => {
  const f = await fixture(t),
    other = await fixture(t);
  const url = f.req().url;
  const post = (body, headers = {}) =>
    new Request(url, {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json", ...headers },
    });
  for (const [req, status] of [
    [new Request(url, { headers: { authorization: "Bearer invalid" } }), 401],
    [post("[]"), 400],
    [post("{"), 400],
    [post(null), 400],
    [post("{}", { "content-type": "text/plain" }), 415],
    [post("{}", { origin: "https://untrusted.invalid" }), 403],
    [post("{}", { "sec-fetch-site": "cross-site" }), 403],
    [post("{}", { "content-length": "32769" }), 413],
    [post("x".repeat(32769)), 413],
    [f.req({ name: "x" }, "bad"), 400],
    [f.req({ wrong: 1 }), 400],
    [f.req({ teamId: other.teamId }), 400],
    [f.req({}, undefined, undefined, "POST", "&extra=1"), 400],
    [f.req({}, undefined, undefined, "POST", "&teamId=two"), 400],
    [f.req({}, undefined, other.token), 403],
    [f.req({}, undefined, (await f.person("MEMBER")).token), 403],
    [
      f.req({}, undefined, undefined, "POST", "", { "x-actor-id": "spoof" }),
      403,
    ],
  ]) {
    const res = await route(req);
    assert.equal(res.status, status, req.url);
    assert.match(res.headers.get("cache-control"), /no-store/);
  }
  assert.equal(
    await f.db.workspaceReceipt.count({ where: { teamId: f.teamId } }),
    0,
  );
  await f.db.workspaceWindow.update({
    where: { teamId_feature: { teamId: f.teamId, feature: "operations" } },
    data: { count: 120 },
  });
  const denied = await route(f.req());
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get("retry-after"), "60");
  await f.db.workspaceWindow.update({
    where: { teamId_feature: { teamId: f.teamId, feature: "operations" } },
    data: { start: new Date(0) },
  });
  assert.equal((await route(f.req())).status, 200);
});
