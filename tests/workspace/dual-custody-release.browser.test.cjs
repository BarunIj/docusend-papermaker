const { browserCases } = require("./fixtures.cjs");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
browserCases(
  "r35-f59-dual-custody-release",
  "Folder approvals",
  async (page, f, login) => {
    const url =
      "/api/v2/docusend_papermaker/dual-custody-release?teamId=" + f.teamId;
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
    async function seed(f) {
      const room = await f.room(),
        db = f.db;
      const folder = await db.dataroomFolder.create({
        data: { dataroomId: room.id, path: "/review", name: "Review" },
      });
      const group = await db.viewerGroup.create({
        data: {
          name: "Buyer",
          domains: [],
          teamId: f.teamId,
          dataroomId: room.id,
        },
      });
      const doc = await db.document.create({
        data: {
          teamId: f.teamId,
          ownerId: f.userId,
          type: "pdf",
          file: "sample.pdf",
          name: "Sample",
          versions: {
            create: {
              versionNumber: 1,
              type: "pdf",
              file: "sample.pdf",
              isPrimary: true,
            },
          },
        },
        include: { versions: true },
      });
      const dd = await db.dataroomDocument.create({
        data: { dataroomId: room.id, folderId: folder.id, documentId: doc.id },
      });
      const command = { folderId: folder.id, groupId: group.id };
      const grants = () =>
        db.viewerGroupAccessControls.findMany({
          where: { groupId: group.id, canView: true },
        });
      return { room, folder, doc, dd, group, command, grants };
    }
    await text("No requests yet.");
    const { command, grants, doc } = await seed(f);
    const first = await f.person("MANAGER"),
      second = await f.person();
    await click("Refresh");
    await page
      .getByLabel("Folder", { exact: true })
      .selectOption(command.folderId);
    await page.getByLabel("Viewer group").selectOption(command.groupId);
    await click("Request approval");
    await saved(1);
    await text("0 of 2 approvals");
    await text("Sample");
    assert.equal(
      await page.getByRole("button", { name: "Approve", exact: true }).count(),
      0,
    );
    await login(first);
    await page.reload();
    await click("Approve");
    await saved(2);
    await text("1 of 2 approvals");
    assert.equal((await grants()).length, 0);
    await login(second);
    await page.reload();
    await click("Approve");
    await saved(3);
    await text("Released for viewing");
    assert.equal((await grants()).length, 2);
    await f.db.documentVersion.update({
      where: { id: doc.versions[0].id },
      data: { file: "different.pdf" },
    });
    await page.reload();
    await text("Access withdrawn");
    assert.equal((await grants()).length, 0);
  },
  { DUAL_CUSTODY_RELEASE_SECRET: randomUUID() },
);
