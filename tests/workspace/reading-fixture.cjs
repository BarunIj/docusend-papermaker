const { randomUUID } = require("node:crypto");
async function seed(f) {
  const { db, userId, teamId } = f;
  const room = await f.room(),
    dataroomId = room.id;
  const doc = await db.document.create({
    data: {
      teamId,
      ownerId: userId,
      name: "Pitch",
      file: "pitch.pdf",
      type: "pdf",
      versions: {
        create: {
          type: "pdf",
          file: "pitch.pdf",
          versionNumber: 1,
          numPages: 3,
          isPrimary: true,
        },
      },
    },
  });
  const link = await db.link.create({
    data: { teamId, dataroomId, linkType: "DATAROOM_LINK" },
  });
  const file = await db.dataroomDocument.create({
    data: { documentId: doc.id, dataroomId },
  });
  const now = Date.now() - 3000;
  async function reader(email = randomUUID() + "@example.invalid") {
    const viewer = await db.viewer.create({
      data: { teamId, email, verified: true },
    });
    const shared = {
      teamId,
      dataroomId,
      linkId: link.id,
      viewerId: viewer.id,
      verified: true,
      viewedAt: new Date(now - 30000),
    };
    const parent = await db.view.create({
      data: { ...shared, viewType: "DATAROOM_VIEW" },
    });
    const child = await db.view.create({
      data: { ...shared, documentId: doc.id, dataroomViewId: parent.id },
    });
    const sample = async (page = 1, end = now, eventId = randomUUID()) =>
      require("../../lib/buyer-engagement/record-reading").recordBuyerReading(
        { headers: {} },
        {
          id: eventId,
          time: end,
          duration: 5000,
          pageNumber: String(page),
          versionNumber: 1,
          ua: "Browser",
          documentId: doc.id,
          viewId: child.id,
          dataroomId,
          linkId: link.id,
        },
        { ...shared, viewId: parent.id },
      );
    await sample();
    return { sample, child, viewer, parent };
  }
  process.env.INVESTOR_PAGE_MEASUREMENT_ENABLED = "true";
  delete process.env.TINYBIRD_TOKEN;
  return { reader, room, doc, link, file, now };
}
module.exports = { seed };
