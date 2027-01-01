const assert = require("node:assert/strict");
const { journey } = require("./exercise.cjs");
journey(
  "r35-f45-ghost-buyer-alert",
  "Buyer activity alerts",
  "ghost-buyer-alert",
  async ({ page, f, button, submit, refresh }) => {
    await page.getByText("No eligible rooms.").waitFor();
    await f.room();
    await refresh();
    await submit("Schedule digest");
    await page.getByText("Series A · Digest enabled").waitFor();
    await button("Check now").click();
    await page.getByText("Saved · Revision 2", { exact: true }).waitFor();
    assert.equal(
      await f.db.ghostDigestSchedule.count({
        where: { teamId: f.teamId, active: true, version: 2 },
      }),
      1,
    );
    return "Waiting for three eligible readers or a fresh summary.";
  },
);
