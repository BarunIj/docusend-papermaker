const { browserCases } = require("./fixtures.cjs");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
browserCases(
  "r35-f25-feature-flags",
  "Feature rollouts",
  async (page, f, login) => {
    const url = "/api/v2/docusend_papermaker/feature-flags?teamId=" + f.teamId;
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

    await text("No rollouts yet.");
    await page.getByLabel("Flag key").fill("beta");
    await page.getByLabel("Audience (%)").fill("100");
    await click("Enable flag");
    await saved(1);
    await text("Your group is treatment.");
    await page.reload();
    await click("Pause beta");
    await saved(2);
    await text("Your group is control.");
    assert.equal(
      await f.db.experimentAssignment.count({ where: { teamId: f.teamId } }),
      2,
    );
    await page.route("**/feature-flags?*", (route) => route.abort(), {
      times: 1,
    });
    await click("Refresh");
    await click("Retry");
    await text("Your group is control.");
  },
  { FEATURE_FLAGS_SIGNING_SECRET: randomUUID() },
);
