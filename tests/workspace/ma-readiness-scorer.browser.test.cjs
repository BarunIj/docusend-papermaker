const assert = require("node:assert/strict");
const { journey } = require("./exercise.cjs");
journey(
  "r35-f42-ma-readiness-scorer",
  "Room readiness",
  "ma-readiness-scorer",
  async ({ f, page, button, refresh, submit }) => {
    await page.getByText("No rooms available.").waitFor();
    const room = await f.room();
    await refresh();
    await page.getByLabel("Data room", { exact: true }).selectOption(room.id);
    await submit("Score room");
    await page.getByText(/0% coverage/).waitFor();
    await button("Mark reviewed").click();
    await page.getByText("Series A · REVIEWED").waitFor();
    assert.equal(
      await f.db.maReadinessScore.count({
        where: { teamId: f.teamId, version: 2 },
      }),
      1,
    );
    await f.db.dataroomFolder.create({
      data: { dataroomId: room.id, name: "Corporate", path: "/corporate" },
    });
    await refresh();
    await page
      .getByText("The checklist or files changed. Score the room again.")
      .waitFor();
    return "Series A · STALE";
  },
);
