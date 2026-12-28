const assert = require("node:assert/strict");
const { journey } = require("./exercise.cjs");
require("./pdf-runtime.cjs")(
  "smart-folder-indexer",
  "smart-folder-auto-classification-numbered-indexer",
);

journey(
  "r35-f48-smart-folder-indexer",
  "Folder index",
  "smart-folder-indexer",
  async ({ page, f, button, submit, refresh }) => {
    const { attach, pdf } = require("./source-fixture.cjs");
    await page.getByText("No rooms available.").waitFor();
    await attach(f, await f.room(), "Lease.pdf", [
      await pdf(["Payroll compensation benefits"]),
    ]);
    await refresh();
    await submit("Build index");
    await page.getByText("4.1.1 · Lease.pdf").waitFor();
    await page.getByLabel("Category for Lease.pdf").selectOption("3");
    await page.getByText("Manually assigned").waitFor();
    await button("Approve index").click();
    await page.getByText("Series A · APPROVED").waitFor();
    assert.equal(
      await f.db.smartFolderIndexBatch.count({
        where: { teamId: f.teamId, status: "APPROVED" },
      }),
      1,
    );
    return "3.1.1 · Lease.pdf";
  },
  require("./source-fixture.cjs").env,
);
