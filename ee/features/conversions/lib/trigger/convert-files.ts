import { readAuthorizedVersionFile } from "@/ee/features/due-diligence/ingestion/storage";
import { AbortTaskRunError, metadata, task } from "@trigger.dev/sdk";
import { put } from "@vercel/blob";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { PDFDocument } from "pdf-lib";

import { putFileServer } from "@/lib/files/put-file-server";
import prisma from "@/lib/prisma";
import { convertPdfToImageRoute } from "@/lib/trigger/pdf-to-image-route";
import {
  convertFilesToPdfQueue,
  convertKeynoteToPdfQueue,
} from "@/lib/trigger/queues";

type Payload = {
  documentVersionId: string;
  documentId: string;
  teamId: string;
};
const runCommand = promisify(execFile);
const OFFICE_TYPES: Readonly<Record<string, string>> = {
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/rtf": "rtf",
  "text/rtf": "rtf",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/vnd.apple.keynote": "key",
  "application/x-iwork-keynote-sffkey": "key",
};
const OUTPUT_LIMIT = 50 * 1024 * 1024;

async function convertOfficeFile(payload: Payload) {
  const { teamId, documentId, documentVersionId } = payload;
  const version = await prisma.documentVersion.findFirst({
    where: { id: documentVersionId, documentId, document: { teamId } },
    select: {
      file: true,
      originalFile: true,
      storageType: true,
      contentType: true,
      versionNumber: true,
      hasPages: true,
    },
  });
  if (!version)
    throw new AbortTaskRunError(
      "Document version does not exist in this workspace.",
    );
  if (version.hasPages)
    return { documentVersionId, status: "already-complete" };
  const source = version.originalFile ?? version.file;
  const extension = version.contentType
    ? OFFICE_TYPES[version.contentType]
    : undefined;
  if (!extension || !Object.hasOwn(OFFICE_TYPES, version.contentType!)) {
    throw new AbortTaskRunError(
      "This Office document format cannot be converted to PDF.",
    );
  }

  if (source === version.file) {
    metadata.set("status", {
      progress: 10,
      text: "Downloading Office document...",
    });
    const bytes = await readAuthorizedVersionFile({
      ...payload,
      file: source,
      storageType: version.storageType,
    });
    const workDir = await mkdtemp(join(tmpdir(), "papermark-office-"));
    try {
      const input = join(workDir, `document.${extension}`);
      const output = join(workDir, "document.pdf");
      const profile = join(workDir, "profile", "user");
      await mkdir(profile, { recursive: true });
      await writeFile(input, bytes, { mode: 0o600 });
      // LibreOffice uses an isolated profile with the highest macro security setting.
      await writeFile(
        join(profile, "registrymodifications.xcu"),
        `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
  </item>
</oor:items>`,
        { mode: 0o600 },
      );
      metadata.set("status", { progress: 30, text: "Converting to PDF..." });
      try {
        await runCommand(
          "/usr/bin/libreoffice",
          [
            `-env:UserInstallation=${pathToFileURL(join(workDir, "profile")).href}`,
            "--headless",
            "--nologo",
            "--nodefault",
            "--norestore",
            "--convert-to",
            "pdf",
            "--outdir",
            workDir,
            input,
          ],
          {
            cwd: workDir,
            env: {
              NODE_ENV: "production",
              HOME: workDir,
              TMPDIR: workDir,
              PATH: "/usr/bin:/bin",
              LANG: "C.UTF-8",
            },
            timeout: 90_000,
            maxBuffer: 64 * 1024,
            killSignal: "SIGKILL",
          },
        );
        const size = (await stat(output)).size;
        if (size <= 0 || size > OUTPUT_LIMIT)
          throw new Error("Invalid PDF size.");
      } catch {
        throw new AbortTaskRunError(
          "Office conversion failed. Verify LibreOffice is available and the document is supported and unlocked.",
        );
      }

      const pdf = await readFile(output);
      const numPages = (await PDFDocument.load(pdf)).getPageCount();
      if (numPages < 1)
        throw new AbortTaskRunError("Converted document has no pages.");

      metadata.set("status", {
        progress: 60,
        text: "Saving converted version...",
      });
      const name = `converted-version-${version.versionNumber}.pdf`;
      const storedFile =
        version.storageType === "S3_PATH"
          ? (
              await putFileServer({
                file: { name, type: "application/pdf", buffer: pdf },
                teamId,
                docId: documentId,
                subfolder: "conversions",
              })
            ).data
          : (
              await put(
                `${teamId}/${documentId}/conversions/${basename(name)}`,
                pdf,
                {
                  access: new URL(source).hostname.includes(".private.")
                    ? "private"
                    : "public",
                  contentType: "application/pdf",
                  allowOverwrite: true,
                },
              )
            ).url;

      await prisma.$transaction(async (tx) => {
        const updated = await tx.documentVersion.updateMany({
          where: {
            id: documentVersionId,
            documentId,
            file: version.file,
            document: { teamId },
          },
          data: { file: storedFile, originalFile: source, numPages },
        });
        if (!updated.count) return;
        await tx.document.updateMany({
          where: {
            id: documentId,
            teamId,
            versions: { some: { id: documentVersionId, isPrimary: true } },
          },
          data: { file: storedFile, originalFile: source, numPages },
        });
      });
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  metadata.set("status", { progress: 80, text: "Generating page previews..." });
  await convertPdfToImageRoute.trigger(
    {
      documentVersionId,
      teamId,
      documentId,
      versionNumber: version.versionNumber,
    },
    { idempotencyKey: `converted-pdf-preview:${teamId}:${documentVersionId}` },
  );
  return { documentVersionId, status: "preview-queued" };
}

export const convertFilesToPdfTask = task({
  id: "convert-files-to-pdf",
  queue: convertFilesToPdfQueue,
  maxDuration: 300,
  run: convertOfficeFile,
});

export const convertKeynoteToPdfTask = task({
  id: "convert-keynote-to-pdf",
  queue: convertKeynoteToPdfQueue,
  maxDuration: 300,
  run: convertOfficeFile,
});
