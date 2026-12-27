const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { browserCases } = require("./fixtures.cjs");

browserCases(
  "r35-f03-multi-tier-vdr",
  "Room access tiers",
  async (page, f, login) => {
    const { db, teamId } = f;
    await page.getByText("No tiered rooms available.").waitFor();
    const room = await f.room();
    await db.dataroomFolder.create({
      data: { name: "Legal files", path: "/legal", dataroomId: room.id },
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    await button("Refresh").click();
    await page
      .getByLabel("Existing data room", { exact: true })
      .selectOption(room.id);
    await page.getByLabel("New tier", { exact: true }).selectOption("TIER_3");
    const api =
      "**/api/v2/docusend_papermaker/multi-tier-virtual-data-rooms-vdr?*";
    const keys = [];
    const capture = async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      keys.push(route.request().headers()["idempotency-key"]);
      if (keys.length === 1) {
        const result = await route.fetch();
        assert.equal(result.status(), 201);
        return route.abort();
      }
      return route.continue();
    };
    await page.route(api, capture);
    await button("Assign tier").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("alert").waitFor();
    await button("Retry").click();
    await page.getByText("Already saved · Revision 1").waitFor();
    assert.ok(keys[0]);
    assert.deepEqual(keys, [keys[0], keys[0]]);
    await page.unroute(api, capture);
    const stored = await db.vdrTierRoom.findFirstOrThrow({ where: { teamId } });
    assert.equal(stored.tierLevel, "TIER_3");
    assert.equal(await db.vdrTierDeltaSnapshot.count({ where: { teamId } }), 1);
    await page.reload();
    await button("View folders").click();
    await page.getByText("Legal files").waitFor();
    await page.getByLabel("Room note").fill("Documents reviewed");
    await button("Save note").click();
    await page.getByText("Saved · Revision 2").waitFor();
    await page.getByText("Documents reviewed", { exact: true }).waitFor();
    await button("Compact history").click();
    await page.getByText("Saved · Revision 3").waitFor();
    await button("Freeze edits").click();
    await page.getByText(/FROZEN · Revision 4/).waitFor();
    assert.equal(await button("Save tier").count(), 0);
    await button("Reopen").click();
    await page.getByText("Saved · Revision 5").waitFor();
    await page.getByLabel("Access tier").selectOption("TIER_2");
    await button("Save tier").click();
    await page.getByText("Saved · Revision 6").waitFor();
    const row = await db.vdrTierRoom.findUniqueOrThrow({
      where: { id: stored.id },
    });
    assert.equal(row.tierLevel, "TIER_2");
    assert.deepEqual(row.payloadJson, { note: "Documents reviewed" });
    const low = await f.person("MEMBER");
    await login(low);
    await page.reload();
    await page.getByText("No tiered rooms available.").waitFor();
    assert.equal(await page.getByText("Documents reviewed").count(), 0);
    const denied = await page.request.get(
      "http://localhost:3000/api/teams/" + teamId + "/datarooms/" + room.id,
    );
    assert.equal(denied.status(), 403);
    const direct =
      "http://localhost:3000/api/teams/" + teamId + "/datarooms/" + room.id;
    for (const suffix of [
      "/folders/legal",
      "/folder-documents/legal",
      "/export-visits",
      "/freeze/download",
      "/documents",
    ]) {
      const deniedRead = await page.request.get(direct + suffix);
      assert.equal(deniedRead.status(), 403, suffix);
      assert.doesNotMatch(
        await deniedRead.text(),
        /Legal files|Documents reviewed/,
      );
    }
    const list = await page.request.get(
      "http://localhost:3000/api/teams/" + teamId + "/datarooms?simple=true",
    );
    assert.equal(list.status(), 200);
    assert.ok(!(await list.json()).datarooms.some((r) => r.id === room.id));
    await login(f);
    await page.reload();
    await page.getByText("Documents reviewed", { exact: true }).waitFor();
    const second = await db.team.create({
      data: {
        name: "Second workspace",
        users: { create: { userId: f.userId, role: "ADMIN" } },
      },
    });
    try {
      await page.reload();
      await page
        .getByRole("combobox", { name: "Workspace", exact: true })
        .selectOption(second.id);
      await button("Switch").click();
      await page.getByText("No tiered rooms available.").waitFor();
      assert.equal(await page.getByText("Documents reviewed").count(), 0);
      await page
        .getByRole("combobox", { name: "Workspace", exact: true })
        .selectOption(teamId);
      await button("Switch").click();
      await page.getByText("Documents reviewed", { exact: true }).waitFor();
    } finally {
      await db.team.delete({ where: { id: second.id } });
    }
    await button("Remove tier").click();
    await button("Confirm removal").click();
    await page.getByText("Saved · Revision 7").waitFor();
    assert.equal(await db.vdrTierRoom.count({ where: { teamId } }), 0);
    assert.equal(await db.dataroom.count({ where: { teamId } }), 1);
  },
  { VDR_AUDIT_HMAC_SECRET: randomUUID(), VDR_STREAM_ENABLED: "false" },
);
