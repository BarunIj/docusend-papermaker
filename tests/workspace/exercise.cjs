const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { fixture, browserCases } = require("./fixtures.cjs");
const secret = randomUUID();
process.env.WORKSPACE_EVIDENCE_SECRET = secret;

async function request(route, r, status) {
  const response = await route[r.method](r);
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify([r.method, body.error]));
  assert.match(response.headers.get("cache-control"), /no-store/);
  return body;
}

async function exercise(t, f, route, alias, command, inspect) {
  const other = await fixture(t);
  const send = (
    body = command,
    key = randomUUID(),
    token = f.token,
    method = "POST",
  ) => f.req(body, key, token, method);
  const denied = await f.person("MEMBER");
  await request(alias, send(command, undefined, other.token), 403);
  await request(route, send(command, undefined, denied.token), 403);
  await request(route, send(command, undefined, "invalid-token"), 401);
  await request(route, send({ ...command, schemaVersion: 2 }), 400);
  await request(route, send({ ...command, extra: "unknown" }), 400);
  await request(route, send({ large: "0".repeat(32768) }), 413);
  const before = await inspect();
  const key = "test-interrupted-" + randomUUID();
  // Fail the dependent receipt after the domain write. This database is a
  // disposable local test database and the constraint affects this key only.
  const constraint = "receipt_" + key.slice(-12);
  await f.db.$executeRawUnsafe(
    `ALTER TABLE "WorkspaceReceipt" ADD CONSTRAINT "${constraint}" CHECK (key <> '${key}') NOT VALID`,
  );
  try {
    await request(route, send(command, key), 503);
    assert.deepEqual(await inspect(), before);
    assert.equal(
      await f.db.workspaceReceipt.count({ where: { teamId: f.teamId, key } }),
      0,
    );
  } finally {
    await f.db.$executeRawUnsafe(
      `ALTER TABLE "WorkspaceReceipt" DROP CONSTRAINT "${constraint}"`,
    );
  }
  const requests = await Promise.all(
    [route, alias, route, alias].map((r) => r.POST(send(command, key))),
  );
  assert.deepEqual(requests.map((r) => r.status).sort(), [200, 200, 200, 201]);
  const values = await Promise.all(requests.map((r) => r.json()));
  assert.equal(new Set(values.map((v) => v.target)).size, 1);
  assert.equal(values.filter((v) => !v.replayed).length, 1);
  assert.equal(
    (await request(alias, send({ ...command, changed: true }, key), 409)).error
      .code,
    "KEY_REUSED",
  );
  const { target, revision } = values[0];
  assert.ok(target && revision > 0);
  assert.notDeepEqual(await inspect(), before);
  const listed = await request(alias, other.req(), 200);
  assert.ok(!JSON.stringify(listed).includes(target));
  await f.db.userTeam.update({
    where: { userId_teamId: { teamId: f.teamId, userId: f.userId } },
    data: { blockedAt: new Date() },
  });
  try {
    await request(alias, f.req(), 403);
    await request(route, send(command, key), 403);
  } finally {
    await f.db.userTeam.update({
      where: { userId_teamId: { teamId: f.teamId, userId: f.userId } },
      data: { blockedAt: null },
    });
  }
  return target;
}

function journey(slug, title, path, scenario, env = {}) {
  browserCases(
    slug,
    title,
    async (page, f, login) => {
      const button = (name) => page.getByRole("button", { name, exact: true });
      const refresh = async () => {
        const result = page.waitForResponse(
          (r) =>
            r.url().includes("/" + path + "?") &&
            r.request().method() === "GET",
        );
        await button("Refresh").click();
        assert.equal((await result).status(), 200);
      };
      const submit = async (name) => {
        const keys = [];
        const glob = "**/api/v2/docusend_papermaker/" + path + "?*";
        const capture = async (r) => {
          if (r.request().method() !== "POST") return r.fallback();
          keys.push(r.request().headers()["idempotency-key"]);
          if (keys.length === 1) {
            const res = await r.fetch();
            assert.equal(res.status(), 201);
            return r.abort();
          }
          return r.continue();
        };
        await page.route(glob, capture);
        await button(name).focus();
        await page.keyboard.press("Enter");
        await page.getByRole("alert").waitFor();
        await button("Retry").click();
        await page.getByText(/Already saved · Revision/).waitFor();
        assert.ok(keys[0]);
        assert.deepEqual(keys, [keys[0], keys[0]]);
        await page.unroute(glob, capture);
      };
      const check = await scenario({ page, f, login, submit, button, refresh });
      await login(f);
      const team = await f.db.team.create({
        data: {
          name: "Another workspace",
          users: { create: { userId: f.userId, role: "ADMIN" } },
        },
      });
      try {
        await page.reload();
        const switchTo = async (id) => {
          await page
            .getByRole("combobox", { name: "Workspace", exact: true })
            .selectOption(id);
          await button("Switch").click();
          await page.waitForURL((u) => u.searchParams.get("team") === id);
          await page
            .getByRole("button", { name: "Refresh", exact: true })
            .waitFor();
        };
        const marker = page.getByText(check, { exact: true }).first();
        await marker.waitFor();
        await switchTo(team.id);
        await marker.waitFor({ state: "detached" });
        await switchTo(f.teamId);
        await marker.waitFor();
      } finally {
        await f.db.team.delete({ where: { id: team.id } });
      }
    },
    { ...env, WORKSPACE_EVIDENCE_SECRET: secret },
  );
}
module.exports = { exercise, request, journey, fixture };
