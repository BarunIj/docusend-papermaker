const { journey } = require("./exercise.cjs");
const { seed } = require("./reading-fixture.cjs");
const assert = require("node:assert/strict");
journey(
  "r35-f78-portfolio-benchmark",
  "Portfolio benchmarks",
  "portfolio-benchmark",
  async ({ page, f, button, submit, refresh }) => {
    await page.getByText("No eligible PDF decks.").waitFor();
    const { reader } = await seed(f);
    for (let i = 0; i < 3; i++) await reader();
    await refresh();
    await submit("Include room");
    await page
      .getByText("Comparison hidden until 20 eligible rooms.")
      .waitFor();
    await button("Refresh contribution").click();
    await page.getByText("Saved · Revision 2", { exact: true }).waitFor();
    assert.equal(
      await f.db.portfolioContribution.count({
        where: { teamId: f.teamId, version: 2 },
      }),
      1,
    );
    return "Series A / Pitch · SEED · Technology";
  },
);
