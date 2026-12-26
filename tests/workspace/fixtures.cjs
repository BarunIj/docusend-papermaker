const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { hashToken } = require("../../lib/api/auth/token");
const { checkDatabase } = require("../../.github/scripts/policy.mjs");
const db = require("../../lib/prisma").default;

async function fixture(t, name = "Acme") {
  checkDatabase(
    process.env.POSTGRES_PRISMA_URL,
    process.env.POSTGRES_PRISMA_URL_NON_POOLING,
  );
  const { id: teamId } = await db.team.create({
    data: { name, limits: { users: 9, datarooms: 4 } },
  });
  const people = [];
  t.after(async () => {
    await db.team.delete({ where: { id: teamId } });
    await db.user.deleteMany({ where: { id: { in: people } } });
  });
  async function person(role = "ADMIN") {
    const email = randomUUID() + "@example.invalid";
    const { id: userId } = await db.user.create({
      data: { email, name: "Reviewer" },
    });
    people.push(userId);
    await db.userTeam.create({ data: { teamId, userId, role } });
    const token = randomUUID();
    await db.restrictedToken.create({
      data: {
        userId,
        teamId,
        hashedKey: hashToken(token),
        scopes: "apis.all",
        partialKey: "test",
        name: "Disposable",
      },
    });
    return { email, userId, token };
  }
  const owner = await person();
  const room = async () =>
    db.dataroom.create({
      data: { teamId, name: "Series A", pId: randomUUID() },
    });
  function req(
    body,
    key = randomUUID(),
    token = owner.token,
    method = body ? "POST" : "GET",
    query = "",
    headers = {},
  ) {
    return new Request("http://localhost:3000/tool?teamId=" + teamId + query, {
      method,
      headers: {
        "content-type": "application/json",
        "Idempotency-Key": key,
        authorization: "Bearer " + token,
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }
  return { ...owner, teamId, person, req, room, db };
}

function browserCases(slug, title, scenario, env = {}) {
  const { before, after } = require("node:test");
  const { encode } = require("next-auth/jwt");
  const { chromium } = require("playwright-core");
  const origin = "http://localhost:3000";
  let server, browser;
  before(
    async () => {
      server = spawn(
        process.execPath,
        [
          require.resolve("next/dist/bin/next"),
          "start",
          "--hostname",
          "127.0.0.1",
          "--port",
          "3000",
        ],
        {
          stdio: ["ignore", "pipe", "inherit"],
          env: { ...process.env, ...env },
        },
      );
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.once("exit", () =>
          reject(Error("Production server exited early")),
        );
        server.stdout.on("data", (part) => {
          if (String(part).includes("Ready in")) resolve();
        });
      });
      browser = await chromium.launch(
        process.env.CHROME_BIN
          ? { executablePath: process.env.CHROME_BIN }
          : { channel: "chrome" },
      );
    },
    { timeout: 30000 },
  );
  after(async () => {
    await browser?.close();
    if (server?.exitCode === null && server.kill()) await once(server, "exit");
    await db.$disconnect();
  });
  for (const width of [390, 1280])
    test(title + " through the production workspace at " + width, async (t) => {
      const f = await fixture(t);
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      t.after(async () => {
        await page.close();
        assert.deepEqual(errors, []);
      });
      await page.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue()
          : route.abort(),
      );
      async function login({ userId, email }) {
        const value = await encode({
          secret: process.env.NEXTAUTH_SECRET,
          token: { sub: userId, email, user: { id: userId, email } },
          maxAge: 600,
        });
        await page
          .context()
          .addCookies([
            {
              url: origin,
              name: "next-auth.session-token",
              value,
              httpOnly: true,
              sameSite: "Lax",
            },
          ]);
      }
      await login(f);
      await page.goto(origin + "/docusend");
      const link = page.locator('a[href="/docusend/' + slug + '"]');
      assert.match(await link.innerText(), new RegExp(title, "i"));
      await link.click();
      await page.getByRole("heading", { name: title, exact: true }).waitFor();
      await scenario(page, f, login);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await login(f);
      await page.goto(origin + "/docusend/" + slug + "?team=" + randomUUID());
      await page.getByText(/This workspace is unavailable/).waitFor();
      await db.userTeam.update({
        where: { userId_teamId: { userId: f.userId, teamId: f.teamId } },
        data: { blockedAt: new Date() },
      });
      await page.goto(origin + "/docusend/" + slug);
      await page.getByText(/This workspace is unavailable/).waitFor();
    });
}
module.exports = { fixture, browserCases };
