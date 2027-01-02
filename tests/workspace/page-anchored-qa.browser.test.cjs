const assert = require("node:assert/strict");
const { journey } = require("./exercise.cjs");
require("./pdf-runtime.cjs")(
  "page-anchored-qa",
  "inline-page-anchored-q-a-bidder-isolated-threads",
);

journey(
  "r35-f63-page-anchored-qa",
  "Page questions",
  "page-anchored-qa",
  async ({ page, f, button, submit, refresh }) => {
    const { attach, pdf } = require("./source-fixture.cjs");
    await page.getByText("No authorized bidder PDFs.").waitFor();
    const room = await f.room();
    await f.db.viewerGroup.create({
      data: {
        teamId: f.teamId,
        dataroomId: room.id,
        name: "Alpha",
        allowAll: true,
      },
    });
    await attach(f, room, "Offer", [await pdf(["Term sheet"])]);
    await refresh();
    await page.getByLabel("Exact quote").fill("Term sheet");
    await page
      .getByLabel("Question", { exact: true })
      .fill("When is the deadline?");
    await submit("Ask question");
    await page.getByLabel("Reply", { exact: true }).fill("Friday afternoon");
    await button("Send reply").click();
    await page.getByText("Reply activity · Revision 2").waitFor();
    assert.equal(
      await f.db.pageQuestionReply.count({ where: { teamId: f.teamId } }),
      1,
    );
    return "Friday afternoon";
  },
  require("./source-fixture.cjs").env,
);
