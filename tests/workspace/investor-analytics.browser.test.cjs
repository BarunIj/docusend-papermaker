const assert = require("node:assert/strict");
const { journey } = require("./exercise.cjs");
const { seed } = require("./reading-fixture.cjs");
journey(
  "r35-f02-investor-analytics",
  "Investor reading",
  "tracked-page-by-page-investor-analytics",
  async ({ page, f, submit, refresh, button }) => {
    await page.getByText("No eligible PDFs.").waitFor();
    const { reader } = await seed(f);
    for (let i = 0; i < 3; i++) await reader();
    await refresh();
    await submit("Measure reading");
    await page.getByText("Page 1 · 3 readers · 15.0 s").waitFor();
    await button("Recalculate").click();
    await page.getByText("Series A / Pitch · Revision 2").waitFor();
    assert.equal(
      await f.db.investorReadingReport.count({ where: { teamId: f.teamId } }),
      1,
    );
    return "Page 1 · 3 readers · 15.0 s";
  },
);
