const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { existsSync } = require("node:fs");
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

  if (existsSync("pages/roast.tsx")) {
    test(
      "workspace recovery keeps the same reviewed PDF at width " + width,
      async (t) => {
        const page = await openPage(t, width);
        await require("./reviewer.cjs")(page, origin);
      },
    );
  }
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
