const { randomUUID } = require("node:crypto");
const { mkdir, writeFile, rm } = require("node:fs/promises");
const { after } = require("node:test");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { PDFDocument } = require("pdf-lib");
const root = join(tmpdir(), "documents-" + randomUUID());
const env = { WORKSPACE_PRIVATE_DOCUMENT_ROOT: root };
process.env.WORKSPACE_PRIVATE_DOCUMENT_ROOT = root;
after(() => rm(root, { recursive: true, force: true }));
async function pdf(lines) {
  const pdf = await PDFDocument.create();
  for (const line of lines) {
    const page = pdf.addPage([480, 640]);
    const [text, y] = typeof line === "string" ? [line, 560] : line;
    page.drawText(text, { x: 30, y, size: 14 });
  }
  return Buffer.from(await pdf.save());
}
async function save(f, data) {
  const file = f.teamId + "/" + randomUUID();
  await mkdir(join(root, f.teamId), { recursive: true });
  await writeFile(join(root, file), data);
  return { file, storageType: "S3_PATH" };
}
async function attach(f, room, name, inputs, type = "pdf", folderId = null) {
  const versions = await Promise.all(
    inputs.map(async (data, i) => ({
      ...(await save(f, data)),
      type,
      versionNumber: i + 1,
      isPrimary: i === inputs.length - 1,
    })),
  );
  const doc = await f.db.document.create({
    data: {
      name,
      teamId: f.teamId,
      ownerId: f.userId,
      type,
      file: versions.at(-1).file,
      storageType: "S3_PATH",
      versions: { create: versions },
    },
    include: { versions: { orderBy: { versionNumber: "asc" } } },
  });
  const attachment = await f.db.dataroomDocument.create({
    data: { dataroomId: room.id, documentId: doc.id, folderId },
  });
  return { ...attachment, doc };
}
module.exports = { pdf, save, attach, env };
