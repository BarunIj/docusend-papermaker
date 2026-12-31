const assert = require("node:assert/strict");
const { journey } = require("./exercise.cjs");
journey(
  "r35-f08-granular-rebac",
  "Folder and file permissions",
  "granular-rebac",
  async ({ page, f, button, submit, refresh }) => {
    await page.getByText("No restricted viewer groups.").waitFor();
    const dataroomId = (await f.room()).id;
    const { id: groupId } = await f.db.viewerGroup.create({
      data: { name: "Bidders", teamId: f.teamId, dataroomId },
    });
    await f.db.dataroomFolder.create({
      data: { name: "Terms", path: "/Terms", dataroomId },
    });
    await refresh();
    await submit("Apply rule");
    await page
      .getByText("Permission notification queued", { exact: true })
      .waitFor();
    await page.getByText("Terms · VIEW", { exact: true }).waitFor();
    assert.equal(
      await f.db.viewerGroupAccessControls.count({
        where: { groupId, canView: true },
      }),
      1,
    );
    await page.getByLabel("Permission").selectOption("DENY");
    await button("Update rule").click();
    await page.getByText("Terms · DENY", { exact: true }).waitFor();
    assert.equal(
      await f.db.viewerGroupAccessControls.count({ where: { groupId } }),
      0,
    );
    return "Terms · DENY";
  },
);
