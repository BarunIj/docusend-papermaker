const { chromium } = require("playwright-core");
const { PrismaClient } = require("@prisma/client");
const { encode } = require("next-auth/jwt");
const { PDFDocument } = require("pdf-lib");
const http = require("node:http"),
  assert = require("node:assert/strict"),
  crypto = require("node:crypto");
const origin = "http://localhost:3000",
  actualFetch = global.fetch;
const test = require("node:test");
const { checkDatabase } = require("../../.github/scripts/policy.mjs");
checkDatabase(
  process.env.POSTGRES_PRISMA_URL,
  process.env.POSTGRES_PRISMA_URL_NON_POOLING,
);

// Exercise the compiled application and real PostgreSQL. Keep all storage,
// Redis, payment and background traffic inside this isolated process.
test("first PDF, capacity denial and hosted Agency upgrade in Chrome", async (t) => {
  const db = new PrismaClient();
  let server,
    browser,
    teamId,
    userId,
    page,
    uploaded = 0,
    upgrades = 0;
  const originalEnv = { ...process.env };
  let prod;
  t.after(async () => {
    try {
      await browser?.close();
      if (server?.listening)
        await new Promise((resolve) => server.close(resolve));
      await prod?.close();
      if (teamId) await db.team.delete({ where: { id: teamId } });
      if (userId) await db.user.delete({ where: { id: userId } });
    } finally {
      await db.$disconnect();
      global.fetch = actualFetch;
      process.env = originalEnv;
    }
  });
  const token = crypto.randomUUID().replaceAll("-", "");
  Object.assign(process.env, {
    NODE_ENV: "production",
    SLACK_CLIENT_ID: "fixture",
    SLACK_CLIENT_SECRET: "fixture",
    SLACK_APP_INSTALL_URL: "https://slack.invalid",
    SLACK_INTEGRATION_ID: "fixture",
    NEXT_PRIVATE_UPLOAD_BUCKET: "localtest",
    NEXT_PRIVATE_ARCHIVE_BUCKET: "localarchive",
    NEXT_PRIVATE_UPLOAD_ACCESS_KEY_ID: "test",
    NEXT_PRIVATE_UPLOAD_SECRET_ACCESS_KEY: "localtest",
    NEXT_PRIVATE_UPLOAD_REGION: "us-east-1",
    NEXT_PUBLIC_UPLOAD_TRANSPORT: "s3",
    NEXT_PRIVATE_UPLOAD_ENDPOINT: "https://storage.invalid",
    UPSTASH_REDIS_REST_URL: "https://redis.invalid",
    UPSTASH_REDIS_REST_TOKEN: "test",
    UPSTASH_REDIS_REST_LOCKER_URL: "https://redis.invalid",
    UPSTASH_REDIS_REST_LOCKER_TOKEN: "test",
    RAZORPAY_KEY_ID: "test",
    RAZORPAY_KEY_SECRET: "secret",
    RAZORPAY_WEBHOOK_SECRET: "webhook-secret",
    RAZORPAY_PRO_PLAN_ID: "plan_pro",
    RAZORPAY_AGENCY_PLAN_ID: "plan_agency",
  });
  const now = Math.floor(Date.now() / 1000);
  const state = {
    id: "sub_" + token,
    plan_id: "plan_agency",
    status: "created",
    short_url: "https://rzp.io/rzp/test",
    paid_count: 0,
    current_start: now,
    current_end: now + 86400,
  };
  global.fetch = async (url, init = {}) => {
    const u = new URL(url.url || url);
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1")
      return actualFetch(url, init);
    if (u.hostname === "api.razorpay.com") {
      if (u.pathname === "/v1/subscriptions") {
        upgrades++;
        assert.equal(JSON.parse(init.body).plan_id, "plan_agency");
      }
      return Response.json(state);
    }
    if (u.hostname === "redis.invalid")
      return Response.json([{ result: null }]);
    throw new Error("Offline provider " + u.hostname);
  };

  const user = await db.user.create({
    data: { name: "Alex", email: "test-" + token + "@example.org" },
  });
  userId = user.id;
  const team = await db.team.create({
    data: { name: "Local test", users: { create: { userId, role: "ADMIN" } } },
  });
  teamId = team.id;
  prod = require("next")({
    dev: false,
    dir: process.cwd(),
    hostname: "localhost",
    port: 3000,
  });
  await prod.prepare();
  const handler = prod.getRequestHandler();
  server = http.createServer((req, res) => handler(req, res));
  await new Promise((ok, fail) => {
    server.on("error", fail);
    server.listen(3000, "127.0.0.1", ok);
  });
  const jwt = await encode({
    secret: process.env.NEXTAUTH_SECRET,
    token: { sub: user.id, email: user.email, user },
  });
  browser = await chromium.launch(
    process.env.CHROME_BIN
      ? { executablePath: process.env.CHROME_BIN }
      : { channel: "chrome" },
  );
  for (const width of [390, 1280]) {
    const errors = [];
    const ctx = await browser.newContext({
      viewport: { width, height: 860 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    ctx.setDefaultTimeout(12000);
    await ctx.addCookies([
      { name: "next-auth.session-token", value: jwt, url: origin },
    ]);
    await ctx.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.hostname === "localhost") return route.continue();
      if (
        url.hostname.endsWith("storage.invalid") ||
        url.hostname.endsWith("amazonaws.com")
      ) {
        if (req.method() === "PUT") {
          uploaded++;
          assert.equal(req.postDataBuffer().slice(0, 5).toString(), "%PDF-");
        }
        return route.fulfill({
          status: 200,
          headers: {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Headers": "*",
            "Access-Control-Allow-Methods": "PUT, GET, OPTIONS",
          },
        });
      }
      if (url.hostname === "rzp.io")
        return route.fulfill({
          status: 200,
          contentType: "text/html",
          body: "<body>Hosted test checkout</body>",
        });
      return route.abort();
    });
    page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    const entry = await page.goto(origin + "/welcome");
    assert.equal(entry.status(), 200);
    assert.match(entry.headers()["cache-control"], /no-store/);
    assert.equal(await page.evaluate(() => window.__NEXT_DATA__.gssp), true);
    await page.getByText(/Drop a PDF or click to choose/).waitFor();
    const input = page.locator("input[type=file]").first();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose a PDF" }).press("Enter");
    await (
      await chooser
    ).setFiles({
      name: "fake.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("not a PDF"),
    });
    await page.getByText("Select a valid PDF file.").waitFor();
    assert.equal(uploaded, 0);
    await input.setInputFiles({
      name: "broken.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-invalid"),
    });
    await page.getByText("Choose a readable, unlocked PDF.").waitFor();
    assert.equal(uploaded, 0);
    const oversized = await PDFDocument.create();
    for (let i = 0; i < 101; i++) oversized.addPage().drawText("Page " + i);
    await input.setInputFiles({
      name: "Many-pages.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(await oversized.save()),
    });
    await page.getByText("Your plan allows up to 100 pages per PDF.").waitFor();
    assert.equal(uploaded, 0);
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("Hello");
    pdf.addPage().drawText("Go");
    const bytes = Buffer.from(await pdf.save());
    const started = Date.now();
    await input.setInputFiles({
      name: "Roadmap.pdf",
      mimeType: "application/pdf",
      buffer: bytes,
    });
    await page.getByText("Your trackable link is ready").waitFor();
    const elapsed = Date.now() - started;
    t.diagnostic(
      "From file selection to a link at " +
        width +
        "px in " +
        elapsed +
        "ms with simulated storage",
    );
    assert.ok(elapsed < 30000);
    const url = await page
      .getByLabel("Trackable link", { exact: true })
      .inputValue();
    assert.equal(uploaded, 1);
    const doc = await db.document.findFirstOrThrow({
      where: { teamId },
      include: { links: true, versions: true },
    });
    assert.equal(doc.numPages, 2);
    assert.equal(url, origin + "/view/" + doc.links[0].id);
    assert.equal(doc.links[0].emailProtected, true);
    await page.getByRole("button", { name: "Copy link" }).click();
    await page.getByText("Copied", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      url,
    );
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
    assert.equal(doc.versions.length, 1);
    assert.equal(doc.versions[0].file, doc.file);
    assert.equal(
      await page
        .getByRole("link", { name: /View analytics/ })
        .getAttribute("href"),
      "/documents/" + doc.id,
    );
    const base = origin + "/api/teams/" + teamId;
    const limits = await (await ctx.request.get(base + "/limits")).json();
    assert.equal(limits.usage.documents, 1);
    assert.equal(limits.usage.links, 1);
    await db.team.update({
      where: { id: teamId },
      data: { limits: { links: 1 } },
    });
    const retry = {
      name: "Second.pdf",
      url: doc.file,
      storageType: "S3_PATH",
      type: "pdf",
      createLink: true,
      contentType: "application/pdf",
      numPages: 2,
      fileSize: bytes.length,
    };
    const create = (data) => ctx.request.post(base + "/documents", { data });
    const foreign = await create({
      ...retry,
      url: "other-team/doc_fixture/file.pdf",
    });
    assert.equal(foreign.status(), 403);
    const member = { userId_teamId: { userId, teamId } };
    await db.userTeam.update({
      where: member,
      data: { blockedAt: new Date() },
    });
    assert.equal((await create(retry)).status(), 404);
    const signing = await ctx.request.post(
      origin + "/api/file/s3/get-presigned-post-url",
      {
        data: {
          fileName: "Second.pdf",
          docId: "doc_fixture",
          contentType: "application/pdf",
          teamId,
        },
      },
    );
    assert.equal(signing.status(), 403);
    await db.userTeam.update({ where: member, data: { blockedAt: null } });
    const post = await create(retry);
    assert.equal(post.status(), 402);
    assert.equal((await post.json()).resource, "links");
    assert.equal(await db.document.count({ where: { teamId } }), 1);
    await page.goto(origin + "/welcome");
    await page.getByText(/reached your link limit/).waitFor();
    await page
      .getByRole("link", { name: "Compare plans", exact: true })
      .click();
    await page.getByRole("button", { name: "Choose Agency" }).waitFor();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.deepEqual(errors, []);
    if (width === 390) {
      await ctx.close();
      await db.document.delete({ where: { id: doc.id } });
      await db.team.update({ where: { id: teamId }, data: { limits: {} } });
      uploaded = 0;
      continue;
    }
    await page.getByRole("button", { name: "Choose Agency" }).click();
    await page.getByText("Hosted test checkout").waitFor();
    assert.equal(upgrades, 1);
    assert.equal(
      (await db.team.findUniqueOrThrow({ where: { id: teamId } })).plan,
      "free",
    );
    state.status = "active";
    state.paid_count = 1;
    const body = JSON.stringify({
      event: "subscription.charged",
      payload: { subscription: { entity: state } },
    });
    const sig = crypto
      .createHmac("sha256", "webhook-secret")
      .update(body)
      .digest("hex");
    const hook = await actualFetch(origin + "/api/webhooks/razorpay", {
      method: "POST",
      body,
      headers: { "X-Razorpay-Signature": sig },
    });
    assert.equal(hook.status, 204);
    assert.equal(
      (await db.team.findUniqueOrThrow({ where: { id: teamId } })).plan,
      "business",
    );
    const returnPath = "/settings/billing/upgrade";
    await page.goto(origin + returnPath);
    assert.equal(new URL(page.url()).pathname, returnPath);
    const current = await ctx.request.get(base + "/billing/plan");
    assert.equal(current.status(), 200);
    const details = await current.json();
    assert.equal(details.razorpay.status, "active");
    assert.equal(details.razorpay.cancelAtEnd, false);
    assert.equal(details.canManageBilling, true);
    await page.getByRole("button", { name: "Cancel renewal" }).waitFor();
    const usage = await (await ctx.request.get(base + "/limits")).json();
    assert.equal(usage.datarooms, 100);
    assert.equal(usage.documents, null);
    for (const k of ["navigation", "room", "entrance", "access"]) {
      const r = await ctx.request.get(origin + "/preview/" + k);
      assert.equal(r.status(), 200);
    }
    assert.deepEqual(errors, []);
  }
});
