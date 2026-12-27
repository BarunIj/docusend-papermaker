const assert = require("node:assert/strict");
const { journey } = require("./exercise.cjs");
journey(
  "r35-f11-telemetry-slo",
  "Service health",
  "telemetry-slo",
  async ({ page, f, refresh, button, submit }) => {
    await page.getByText("No recent operations to measure.").waitFor();
    const r = await page.request.get(
      "http://localhost:3000/api/v2/docusend_papermaker/multi-tier-virtual-data-rooms-vdr?teamId=" +
        f.teamId,
    );
    assert.equal(r.status(), 200);
    await refresh();
    await page
      .getByLabel("Operation", { exact: true })
      .selectOption("multi-tier-vdr");
    await submit("Measure window");
    const row = await f.db.telemetrySloWindow.findFirstOrThrow({
      where: { teamId: f.teamId },
    });
    assert.equal(row.serviceName, "multi-tier-vdr");
    assert.equal(row.totalTraces, 1);
    await page.reload();
    await button("Mark reviewed").click();
    await page.getByText("multi-tier-vdr · REVIEWED").waitFor();
    const href = await page
      .getByRole("link", { name: "Export measurements" })
      .getAttribute("href");
    assert.equal(JSON.parse(decodeURIComponent(href.split(",")[1])).units, 0);
    return "multi-tier-vdr · REVIEWED";
  },
  { VDR_AUDIT_HMAC_SECRET: require("node:crypto").randomUUID() },
);
