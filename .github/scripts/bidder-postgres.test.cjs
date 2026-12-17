const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { PrismaClient } = require("@prisma/client");
const { PDFDocument, StandardFonts } = require("pdf-lib");
const db = new PrismaClient();
const url = new URL(process.env.POSTGRES_PRISMA_URL);
assert.equal(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), true);
assert.equal(url.pathname.endsWith("_test"), true);
globalThis.prisma = db;
function stub(path, exports) {
  const id = require.resolve(path);
  require.cache[id] = { id, loaded: true, exports };
}
const seen = [];
async function pdfFile(line) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([612, 792]);
  pdf.addPage([612, 792]).drawText(line, { x: 50, y: 700, size: 11, font });
  return pdf.save();
}
test("nested denials, membership changes and physical PDF citations use real bidder and document rows", async (t) => {
  t.after(() => db.$disconnect());
  const data = await pdfFile(
    "Annual recurring revenue was $12 million for FY 2025.",
  );
  stub("@/lib/files/get-file", { getFile: async ({ data }) => data });
  t.mock.method(globalThis, "fetch", async (url) => {
    seen.push(url);
    return new Response(data);
  });
  const { getDiligenceDraft } = require("@/lib/diligence-qa/draft.ts");
  const team = await db.team.create({
    data: { name: "Test " + randomUUID(), plan: "datarooms" },
  });
  const teamId = team.id;
  try {
    const room = await db.dataroom.create({
      data: {
        teamId,
        pId: "dr_" + randomUUID(),
        name: "Review",
        conversationsEnabled: true,
      },
    });
    const dataroomId = room.id;
    const viewer = await db.viewer.create({
      data: { teamId, email: "bidder@example.invalid", verified: true },
    });
    const viewerId = viewer.id;
    const group = await db.viewerGroup.create({
      data: {
        name: "Bidder 1",
        dataroomId,
        teamId,
        domains: [],
        members: { create: { viewerId } },
      },
    });
    const groupId = group.id;
    const link = await db.link.create({
      data: {
        teamId,
        dataroomId,
        linkType: "DATAROOM_LINK",
        enableConversation: true,
        groupId,
        audienceType: "GROUP",
        allowList: [],
        denyList: [],
      },
    });
    const linkId = link.id;
    const parent = await db.dataroomFolder.create({
      data: { dataroomId, name: "Finance", path: "/finance" },
    });
    const child = await db.dataroomFolder.create({
      data: {
        dataroomId,
        name: "Assets",
        path: "/finance/assets",
        parentId: parent.id,
      },
    });
    const accessible =
      "https://example.public.blob.vercel-storage.com/current.pdf";
    async function insert(url, folderId) {
      const doc = await db.document.create({
        data: {
          name: "Revenue 2025.pdf",
          file: url,
          type: "pdf",
          teamId,
          versions: {
            create: {
              versionNumber: 1,
              isPrimary: true,
              file: url,
              type: "pdf",
              contentType: "application/pdf",
              numPages: 2,
            },
          },
        },
        include: { versions: true },
      });
      return db.dataroomDocument.create({
        data: { dataroomId, documentId: doc.id, folderId },
        include: { document: { include: { versions: true } } },
      });
    }
    const offered = await insert(accessible, child.id);
    const denied = await insert(
      "https://example.public.blob.vercel-storage.com/inaccessible.pdf",
      null,
    );
    await db.viewerGroupAccessControls.createMany({
      data: [
        {
          groupId,
          itemId: offered.id,
          itemType: "DATAROOM_DOCUMENT",
          canView: true,
        },
        {
          groupId,
          itemId: denied.id,
          itemType: "DATAROOM_DOCUMENT",
          canView: false,
        },
        {
          groupId,
          itemId: parent.id,
          itemType: "DATAROOM_FOLDER",
          canView: false,
        },
        {
          groupId,
          itemId: child.id,
          itemType: "DATAROOM_FOLDER",
          canView: true,
        },
      ],
    });
    const view = await db.view.create({
      data: {
        teamId,
        linkId,
        dataroomId,
        viewerId,
        verified: true,
        groupId,
        viewType: "DATAROOM_VIEW",
      },
    });
    const thread = await db.conversation.create({
      data: {
        teamId,
        dataroomId,
        linkId,
        viewerGroupId: groupId,
        initialViewId: view.id,
        dataroomDocumentId: denied.id,
        participants: { create: { viewerId, role: "OWNER" } },
        messages: {
          create: {
            content: "What was the annual recurring revenue for FY 2025?",
            viewId: view.id,
            viewerId,
          },
        },
      },
    });
    const scope = { teamId, dataroomId, conversationId: thread.id };
    const hide = await getDiligenceDraft(scope);
    assert.deepEqual(hide.citations, []);
    assert.deepEqual(seen, []);
    await db.viewerGroupAccessControls.update({
      where: { groupId_itemId: { groupId, itemId: parent.id } },
      data: { canView: true },
    });
    const grant = await getDiligenceDraft(scope);
    assert.equal(grant.citations.length, 1);
    const cite = grant.citations[0],
      target = new URL(cite.href);
    assert.equal(cite.page, 2);
    assert.equal(target.pathname, "/view/" + linkId + "/d/" + offered.id);
    assert.equal(
      target.searchParams.get("citationVersion"),
      offered.document.versions[0].id,
    );
    assert.deepEqual(seen, [accessible]);
    await db.viewerGroupMembership.delete({
      where: { viewerId_groupId: { viewerId, groupId } },
    });
    assert.equal(await getDiligenceDraft(scope), null);
    assert.deepEqual(seen, [accessible]);
  } finally {
    await db.team.delete({ where: { id: teamId } });
  }
});
