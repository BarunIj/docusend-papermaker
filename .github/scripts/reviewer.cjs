// Used only in builds containing the public reviewer. Keep the real PDF renderer,
// workspace state and upload client, and replace paid services at the HTTP boundary.
const assert = require("node:assert/strict");
const { PDFDocument } = require("pdf-lib");

module.exports = async function verifyReviewer(page, origin) {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Proposal for a synthetic customer");
  const bytes = Buffer.from(await pdf.save());
  let reviews = 0;
  let uploads = 0;
  let documents = 0;
  let state = "loading";
  const { promise, resolve } = Promise.withResolvers();
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await page.route(origin + "/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    switch (path) {
      case "/api/auth/session":
        return route.fulfill({
          json: {
            user: { id: "tester", email: "test@example.invalid" },
            expires: new Date(Date.now() + 60000).toISOString(),
          },
        });
      case "/api/teams":
        if (state === "loading") await promise;
        if (state === "failed")
          return route.fulfill({ status: 503, json: { error: "offline" } });
        return route.fulfill({
          json:
            state === "empty"
              ? []
              : [
                  { id: "first", name: "First" },
                  { id: "selected", name: "Chosen" },
                ],
        });
      case "/api/roast":
        reviews++;
        assert.match(
          request.postDataJSON().pages[0],
          /^data:image\/jpeg;base64,/,
        );
        return route.fulfill({
          json: {
            summary: "Fixture assessment",
            pages: [
              {
                page: 1,
                title: "Intro",
                clarity: "State the offer",
                metrics: "Add evidence",
                callToAction: "Arrange a call",
              },
            ],
          },
        });
      case "/api/file/s3/get-presigned-post-url":
        assert.equal(request.postDataJSON().teamId, "selected");
        return route.fulfill({
          json: {
            url: origin + "/api/test-upload",
            key: "selected/doc/proposal.pdf",
          },
        });
      case "/api/test-upload":
        assert.deepEqual(request.postDataBuffer(), bytes);
        uploads++;
        return route.fulfill({ status: 200, body: "" });
      case "/api/teams/selected/documents":
        assert.equal(request.postDataJSON().createLink, true);
        documents++;
        return route.fulfill({
          json: { id: "doc", links: [{ id: "tracked" }] },
        });
      default:
        return route.fulfill({ json: {} });
    }
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(origin + "/roast");
  await button("Proposal").click();
  await page.locator("input[type=file]").setInputFiles({
    name: "Proposal.pdf",
    mimeType: "application/pdf",
    buffer: bytes,
  });
  await button("Roast my proposal").click();
  await page.getByText("Fixture assessment").waitFor();
  await page.getByText(/Loading your workspace/).waitFor();
  state = "failed";
  resolve();
  await page.getByText(/couldn’t load your workspace/).waitFor();
  state = "empty";
  await button("Retry").click();
  await page.getByText(/No workspace found/).waitFor();
  assert.equal(uploads, 0);
  state = "ready";
  await button("Check again").click();
  await page.getByLabel("Workspace", { exact: true }).selectOption("selected");
  await button("Create trackable link").click();
  await button("Copy link").click();
  await page.getByText("Link copied.").waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    origin + "/view/tracked",
  );
  assert.equal(
    await page
      .getByRole("link", { name: "View document analytics" })
      .getAttribute("href"),
    "/documents/doc",
  );
  assert.deepEqual([reviews, uploads, documents], [1, 1, 1]);
};
