const { browserCases } = require("./fixtures.cjs");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
browserCases(
  "r35-f13-cloudevents-outbox",
  "Workflow deliveries",
  async (page, f, login) => {
    const url =
      "/api/v2/docusend_papermaker/cloudevents-outbox?teamId=" + f.teamId;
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

    await text("No deliveries yet.");
    const { db, teamId, userId } = f;
    const doc = await db.document.create({
      data: {
        teamId,
        ownerId: userId,
        name: "Series A",
        type: "pdf",
        file: "report.pdf",
      },
    });
    await db.link.create({
      data: {
        teamId,
        ownerId: userId,
        name: "Board meeting",
        documentId: doc.id,
        allowList: [],
        denyList: [],
      },
    });
    await click("Refresh");
    await click("Queue publication");
    await saved(1);
    await page.reload();
    await text("workflow · PENDING · Attempts 0");
    assert.equal(await db.cloudEventsOutbox.count({ where: { teamId } }), 1);
  },
  {
    DOCUSEND_WORKFLOW_TARGETS: JSON.stringify([
      { name: "workflow", url: "https://test.example.invalid/workflow" },
    ]),
    DOCUSEND_CLOUDEVENTS_SIGNING_SECRET: randomUUID(),
  },
);
