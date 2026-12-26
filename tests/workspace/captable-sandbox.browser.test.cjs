const { browserCases } = require("./fixtures.cjs");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
browserCases(
  "r35-f68-captable-sandbox",
  "Ownership scenarios",
  async (page, f, login) => {
    const url =
      "/api/v2/docusend_papermaker/captable-sandbox?teamId=" + f.teamId;
    const anonymous = await page.context().browser().newContext();
    try {
      const denial = await anonymous.request.get("http://localhost:3000" + url);
      assert.equal(denial.status(), 401);
    } finally {
      await anonymous.close();
    }
    const click = async (name) =>
      page.getByRole("button", { name, exact: true }).press("Enter");
    const saved = async (revision) =>
      page.getByText("Saved · Revision " + revision, { exact: true }).waitFor();
    const text = async (value) =>
      page.getByText(value, { exact: true }).waitFor();

    await text("Create or unfreeze a data room to start.");
    await f.room();
    await click("Refresh");
    await page.getByLabel("Scenario name").fill("Seed");
    await page.getByLabel("As of").fill("2026-01-01");
    await click("Save scenario");
    await saved(1);
    await text("Existing holders 72.00%");
    await text("Post-money value $12,500,000.00");
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      click("Export totals"),
    ]);
    const csv = await require("node:fs/promises").readFile(
      await file.path(),
      "utf8",
    );
    assert.equal(file.suggestedFilename(), "ownership-totals-v1.csv");
    assert.ok(
      csv.includes("Existing percent,72.00\r\n") &&
        csv.includes("Post money USD,12500000.00\r\n"),
    );
    assert.ok(!csv.includes("Seed") && !csv.includes(f.teamId));
    await click("Edit inputs");
    await page
      .getByRole("slider", { name: "Pre-money pool (%) slider" })
      .press("Home");
    assert.equal(
      await page.getByLabel("Pre-money pool (%)", { exact: true }).inputValue(),
      "0",
    );
    await click("Save revision");
    await saved(2);
    await text("Existing holders 80.00%");
    await page.reload();
    await text("Seed · v2");
    const other = await f.person();
    await login(other);
    await page.reload();
    await text("No saved scenarios yet.");
    assert.equal(
      await page.getByRole("button", { name: "Export totals" }).count(),
      0,
    );
    await login(f);
    await page.reload();
    await click("Archive");
    await saved(3);
    await text("No saved scenarios yet.");
    assert.equal(
      await f.db.capTableSandboxUsageEvent.count({
        where: { teamId: f.teamId },
      }),
      3,
    );
  },
  { CAPTABLE_SANDBOX_SECRET: randomUUID() },
);
