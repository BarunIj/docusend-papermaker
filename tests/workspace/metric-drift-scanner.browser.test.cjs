const assert = require("node:assert/strict");
const { journey } = require("./exercise.cjs");
require("./pdf-runtime.cjs")(
  "metric-drift-scanner",
  "cross-document-contradiction-metric-drift-scanner",
);

journey(
  "r35-f44-metric-drift-scanner",
  "Metric comparisons",
  "metric-drift-scanner",
  async ({ page, f, button, submit, refresh }) => {
    const { attach, pdf } = require("./source-fixture.cjs");
    await page.getByText("No comparable documents.").waitFor();
    const room = await f.room();
    const a = await attach(f, room, "Deck", [
      await pdf(["ARR FY2025 USD 100"]),
    ]);
    await attach(f, room, "Model", [Buffer.from("ARR,FY2025,EUR,100")], "csv");
    await refresh();
    await page.getByLabel("Baseline").selectOption(a.id);
    await submit("Compare metrics");
    await page.getByText("Difference USD 25.00 · 25%").waitFor();
    await button("Confirm").click();
    await page.getByText("ARR · CONFIRMED").waitFor();
    assert.equal(
      await f.db.metricDriftScan.count({
        where: { teamId: f.teamId, status: "CONFIRMED" },
      }),
      1,
    );
    return "Difference USD 25.00 · 25%";
  },
  {
    ...require("./source-fixture.cjs").env,
    ...{
      WORKSPACE_METRIC_FX: JSON.stringify({
        period: "FY2025",
        asOf: "2025-12-31T00:00:00Z",
        source: "Fixture closing rates",
        usd: { EUR: "1.25" },
      }),
    },
  },
);
