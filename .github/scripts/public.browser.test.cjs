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
