const { browserCases } = require("./fixtures.cjs");
const assert = require("node:assert/strict");
browserCases(
  "activity",
  "Recent changes",
  async (page, { db, teamId, userId, person }) => {
    await page.getByText("No confirmed changes yet.").waitFor();
    const other = await person("MEMBER");
    await db.workspaceReceipt.createMany({
      data: [userId, other.userId].map((actorId, i) => ({
        teamId,
        actorId,
        key: "example-" + i,
        digest: "abc",
        feature: "Activity",
        revision: 1,
        target: i ? "Other account" : "My change",
      })),
    });
    await page.reload();
    await page.getByText("My change").waitFor();
    assert.equal(await page.getByText("Other account").count(), 0);
    await page.getByRole("button", { name: "Switch" }).press("Enter");
    await page.waitForURL("**/activity?team=" + teamId);
  },
);
