const { browserCases } = require("./fixtures.cjs");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
browserCases(
  "r35-f58-hash-chained-audit",
  "Audit history",
  async (page, f, login) => {
    const url =
      "/api/v2/docusend_papermaker/hash-chained-audit?teamId=" + f.teamId;
    const anonymous = await page.context().browser().newContext();
    try {
      const denial = await anonymous.request.get("http://localhost:3000" + url);
      assert.equal(denial.status(), 401);
    } finally {
      await anonymous.close();
    }
    const click = async (name) =>
      page.getByRole("button", { name, exact: true }).press("Enter");
    const saved = async (revision) =>
      page.getByText("Saved · Revision " + revision, { exact: true }).waitFor();
    const text = async (value) =>
      page.getByText(value, { exact: true }).waitFor();
    const makeView = async (f) => {
      const room = await f.room();
      const link = await f.db.link.create({
        data: {
          teamId: f.teamId,
          ownerId: f.userId,
          dataroomId: room.id,
          linkType: "DATAROOM_LINK",
          allowList: [],
          denyList: [],
        },
      });
      return f.db.view.create({
        data: {
          teamId: f.teamId,
          dataroomId: room.id,
          linkId: link.id,
          viewType: "DATAROOM_VIEW",
          viewerEmail: "hidden@example.invalid",
          verified: true,
        },
      });
    };
    await text("No unsealed visits.");
    const view = await makeView(f);
    await click("Refresh");
    await click("Seal visit");
    await saved(1);
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      click("Download evidence"),
    ]);
    const data = JSON.parse(
      await require("node:fs/promises").readFile(await file.path(), "utf8"),
    );
    assert.equal(data.entries[0].payloadJson.viewId, view.id);
    assert.equal(data.entries[0].entryHash, data.checkpoint.slice(2));
    await page.reload();
    await page.getByLabel("Retained checkpoint").fill(data.checkpoint);
    await click("Verify checkpoint");
    await text("Checkpoint verified.");
  },
  { AUDIT_KEY_V1: randomUUID(), AUDIT_CURRENT_KEY: "V1" },
);
