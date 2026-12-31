const assert = require("node:assert/strict");
const { journey } = require("./exercise.cjs");
require("./pdf-runtime.cjs")(
  "version-diff-overlay",
  "redline-version-diff-visual-overlay",
);

journey(
  "r35-f50-version-diff-overlay",
  "Version comparison",
  "version-diff-overlay",
  async ({ page, f, button, submit, refresh }) => {
    const { attach, pdf } = require("./source-fixture.cjs");
    await page.getByText("No PDFs with two revisions.").waitFor();
    await attach(f, await f.room(), "Offer", [
      await pdf(["Before", "Last"]),
      await pdf(["After"]),
    ]);
    await refresh();
    await submit("Compare revisions");
    await page.getByText("Page 2 · Page removed").waitFor();
    await page.getByText("1 added · 2 removed · 0 moved").waitFor();
    await page
      .getByRole("paragraph")
      .filter({ hasText: /^Added · After$/ })
      .waitFor();
    const overlay = page.getByRole("img", {
      name: "After page 1",
      exact: true,
    });
    assert.equal(
      await overlay.locator("rect title").textContent(),
      "Added · After",
    );
    assert.equal(
      await page.locator("svg[aria-label='After page 1'] rect").count(),
      2,
    );
    await button("Mark reviewed").click();
    await page.getByText("Offer · v1 to v2 · REVIEWED").waitFor();
    return "Page 2 · Page removed";
  },
  require("./source-fixture.cjs").env,
);
