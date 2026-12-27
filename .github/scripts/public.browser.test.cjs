const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { before, after, test } = require("node:test");
const { chromium } = require("playwright-core");

const origin = "http://localhost:3000";
let server;
let browser;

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
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.once("exit", () =>
        reject(
          new Error(
            "Next.js exited before the smoke tests. Check that port 3000 is free.",
          ),
        ),
      );
      server.stdout.on("data", (chunk) => {
        if (chunk.toString().includes("Ready in")) resolve();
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
});

async function openPage(t, width) {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  return page;
}

for (const width of [390, 1280]) {
  test(
    "signed-out document access redirects to login at width " + width,
    async (t) => {
      const page = await openPage(t, width);
      const result = await page.goto(origin + "/documents");
      assert.equal(result.status(), 200);
      const destination = new URL(page.url());
      assert.equal(destination.pathname, "/login");
      assert.equal(destination.searchParams.get("next"), "/documents");
      await page.getByRole("textbox", { name: "Email", exact: true }).waitFor();
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    },
  );

  test(
    "workspace recovery keeps the same reviewed PDF at width " + width,
    async (t) => {
      const page = await openPage(t, width);
      await require("./reviewer.cjs")(page, origin);
    },
  );
}

test("compiled public routes enforce request contracts and deny unauthenticated exports", async () => {
  async function check(path, status, method = "GET", body) {
    const response = await fetch(origin + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, status, method + " " + path);
    if (path.startsWith("/api/roast"))
      assert.match(response.headers.get("cache-control"), /no-store/);
    return response;
  }
  const scope = "/api/teams/not-a-team/datarooms/not-a-room";
  await check("/ingest/static/array.js", 404);
  await check("/api/views/pages", 400, "POST", {
    viewId: "invalid",
    pageNumbers: [],
  });
  await check("/api/ai/store/briefing", 400, "POST", {
    linkId: "bad",
    extra: "id",
  });
  await check("/api/ai/store/briefing", 401, "POST", {
    linkId: "link",
    dataroomId: "room",
  });
  await check("/api/record_view", 403, "POST", {
    viewId: "copied",
    documentId: "doc",
    linkId: "link",
    pageNumber: 2,
    duration: 2000,
  });
  await check(
    scope + "/conversations/question/diligence-draft",
    401,
    "POST",
    {},
  );
  await check(scope + "/readiness", 401);
  await check(scope + "/readiness?format=xlsx", 401);
  await check(scope + "/buyer-engagement?format=csv", 401);
  const method = await check("/api/roast", 405);
  assert.equal(method.headers.get("allow"), "POST");
  for (const pages of [
    [],
    ["data:image/jpeg;base64,/9j/4P/Z"],
    ["https://untrusted.invalid/page.jpg"],
  ]) {
    const result = await check("/api/roast", 400, "POST", {
      kind: "proposal",
      pages,
    });
    assert.deepEqual(await result.json(), {
      error: "Invalid page previews. Please select the PDF again.",
    });
  }
});

test("production v2 APIs require an authenticated team context", async () => {
  for (const [method, path] of [
    ["GET", "billing/usage"],
    ["POST", "onboarding/first-link"],
    ["GET", "deal-rooms"],
    ["PUT", "agency-portal"],
    ["POST", "crm-sync/connections"],
  ]) {
    const url = origin + "/api/v2/teams/unknown/" + path;
    const result = await fetch(url, { method, redirect: "manual" });
    assert.equal(result.status, 401, path);
    assert.match(result.headers.get("cache-control"), /no-store/);
    const denied = await fetch(url, {
      method,
      headers: { "x-actor-roles": "ADMIN" },
    });
    assert.equal(denied.status, 403, path);
  }
});

for (const width of [390, 1280]) {
  test(
    "workspace creates a usable document URL and enforces payment on the server at " +
      width,
    async (t) => {
      const { checkDatabase } = require("./policy.mjs");
      checkDatabase(
        process.env.POSTGRES_PRISMA_URL,
        process.env.POSTGRES_PRISMA_URL_NON_POOLING,
      );
      const { PrismaClient } = require("@prisma/client");
      const { encode } = require("next-auth/jwt");
      const { randomUUID } = require("node:crypto");
      const db = new PrismaClient();
      const email = randomUUID() + "@example.invalid";
      const { id: userId } = await db.user.create({
        data: { email, name: "Owner" },
      });
      const { id: teamId } = await db.team.create({
        data: {
          name: "Workspace",
          users: { create: { userId, role: "ADMIN", status: "ACTIVE" } },
        },
      });
      t.after(async () => {
        await db.team.delete({ where: { id: teamId } });
        await db.user.delete({ where: { id: userId } });
        await db.$disconnect();
      });
      const file = "investor.pdf";
      const doc = await db.document.create({
        data: {
          teamId,
          ownerId: userId,
          type: "pdf",
          file,
          name: file,
          versions: {
            create: {
              versionNumber: 1,
              type: "pdf",
              file,
              fileSize: 2000,
              isPrimary: true,
            },
          },
        },
        include: { versions: true },
      });
      const page = await openPage(t, width);
      const cookie = await encode({
        secret: process.env.NEXTAUTH_SECRET,
        token: { sub: userId, email, user: { id: userId, email } },
        maxAge: 600,
      });
      await page.context().addCookies([
        {
          url: origin,
          name: "next-auth.session-token",
          value: cookie,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      const response = await page.goto(origin + "/docusend");
      assert.equal(response.status(), 200);
      await page.getByRole("link", { name: /Open Console/ }).click();
      const name = page.getByLabel("Link name");
      await name.fill("Board review");
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      const created = page.waitForResponse((r) =>
        r.url().endsWith("/onboarding/first-link"),
      );
      await page
        .getByRole("button", { name: "Create tracked link" })
        .press("Enter");
      const result = await created;
      assert.equal(result.status(), 201);
      const { shareUrl, linkSlug } = await result.json();
      assert.equal(
        await page.getByRole("link", { name: shareUrl }).getAttribute("href"),
        shareUrl,
      );
      const link = await db.link.findUniqueOrThrow({ where: { id: linkSlug } });
      assert.equal(link.name, "Board review");
      assert.equal(link.documentId, doc.id);
      assert.equal(link.teamId, teamId);
      const viewer = await page.goto(new URL(shareUrl, origin).href);
      assert.equal(viewer.status(), 200);
      await page.locator('input[type="email"]').first().waitFor();
      const payment = await page.request.put(
        origin + "/api/v2/paywall/links/" + link.id,
        {
          data: {
            priceCents: 1000,
            stripeConnectAccountId: "acct_1234",
            headline: "Unlock the board report",
          },
        },
      );
      assert.equal(payment.status(), 200);
      await page.reload();
      await page.getByText("Unlock the board report").waitFor();
      const denied = await page.request.post(origin + "/api/views", {
        data: { linkId: link.id, documentVersionId: doc.versions[0].id },
      });
      assert.equal(denied.status(), 402);
      assert.equal(await db.view.count({ where: { linkId: link.id } }), 0);
      // A visit created before an owner enabled payment must not authorize a new download.
      const visit = await db.view.create({
        data: { documentId: doc.id, linkId: link.id },
      });
      const download = await page.request.post(origin + "/api/links/download", {
        data: { viewId: visit.id, linkId: link.id },
      });
      assert.equal(download.status(), 402);
      assert.equal(
        (await db.view.findUniqueOrThrow({ where: { id: visit.id } }))
          .downloadedAt,
        null,
      );
      await db.userTeam.update({
        where: { userId_teamId: { userId, teamId } },
        data: { blockedAt: new Date() },
      });
      const blocked = await page.request.get(
        origin + "/api/v2/teams/" + teamId + "/billing/usage",
      );
      assert.equal(blocked.status(), 403);
    },
  );
}
