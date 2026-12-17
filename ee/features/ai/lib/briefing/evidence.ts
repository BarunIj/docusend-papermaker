import { PDF } from "@libpdf/core";

import { getFile } from "@/lib/files/get-file";
import { getOpenAI } from "@/lib/openai";

import type { BriefingScope } from "./access";

export interface Evidence {
  dataroomDocumentId: string;
  name: string;
  page: number;
  versionNumber: number;
  text: string;
}

export class BriefingError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const maxFileBytes = 32 * 1024 * 1024;
const tooLarge = () =>
  new BriefingError(
    413,
    "This room exceeds the briefing limits. Ask the owner to share a smaller set of PDFs.",
  );
type Version =
  BriefingScope["documents"][number]["document"]["versions"][number];

export const normalize = (text: string) => text.replace(/\s+/g, " ").trim();

async function readPDF(teamId: string, version: Version, signal: AbortSignal) {
  if (Number(version.fileSize) > maxFileBytes) throw tooLarge();
  if (
    version.storageType === "S3_PATH" &&
    (!version.file.startsWith(teamId + "/") ||
      version.file.split("/").includes(".."))
  ) {
    throw new Error("Invalid storage key");
  }
  const url = await getFile({
    type: version.storageType,
    data: version.file,
    isDownload: true,
  });
  if (version.storageType === "VERCEL_BLOB") {
    const { protocol, hostname, port, username, password } = new URL(url);
    if (
      port ||
      username ||
      password ||
      protocol !== "https:" ||
      !hostname.endsWith(".blob.vercel-storage.com")
    ) {
      throw new Error("Invalid blob location");
    }
  }
  const response = await fetch(url, {
    signal,
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok || !response.body) throw new Error("Source unavailable");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxFileBytes) throw tooLarge();
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks, length);
}

export async function collectEvidence(
  scope: BriefingScope,
  signal: AbortSignal,
) {
  const { vectorStoreId, documents, teamId, dataroomId } = scope;
  const unavailable = new BriefingError(
    422,
    "No readable indexed PDFs are available. Ask the room owner to index PDFs with selectable text.",
  );
  if (!vectorStoreId || !documents.length) throw unavailable;

  // File search snippets have no reliable page boundaries. Intersect the
  // entire paginated room index with current, accessible primary versions,
  // then recover physical page numbers from those exact PDFs.
  const nonPdfFiles = documents.filter(({ document }) => {
    const version = document.versions[0];
    return version && version.contentType !== "application/pdf";
  }).length;
  const candidates = new Map(
    documents.flatMap(({ id, document }) => {
      const [version] = document.versions;
      if (
        document.versions.length !== 1 ||
        !version.fileId ||
        version.contentType !== "application/pdf"
      )
        return [];
      return [[version.fileId, { id, document, version }] as const];
    }),
  );
  if (!candidates.size) throw unavailable;
  const indexed = getOpenAI().vectorStores.files.list(
    vectorStoreId,
    { limit: 100, filter: "completed" },
    { signal, maxRetries: 0 },
  );
  const pages: Evidence[] = [];
  let reviewed = 0;
  let indexedFiles = 0;
  let unreadablePages = 0;
  let characters = 0;
  let bytes = 0;
  for await (const file of indexed) {
    const match = candidates.get(file.id);
    if (
      !match ||
      file.status !== "completed" ||
      file.vector_store_id !== vectorStoreId
    )
      continue;
    const { id, document, version } = match;
    const attrs = file.attributes;
    if (
      attrs?.teamId !== teamId ||
      attrs.dataroomId !== dataroomId ||
      attrs.documentId !== document.id ||
      attrs.versionId !== version.id ||
      attrs.dataroomDocumentId !== id
    )
      continue;
    candidates.delete(file.id);
    indexedFiles++;
    signal.throwIfAborted();
    // Parse one PDF at a time to keep peak memory bounded.
    const data = await readPDF(teamId, version, signal);
    bytes += data.byteLength;
    if (bytes > 160 * 1024 * 1024) throw tooLarge();
    const pdf = await PDF.load(data);
    if (pages.length + unreadablePages + pdf.getPageCount() > 2000)
      throw tooLarge();
    const before = pages.length;
    for (const [index, page] of pdf.getPages().entries()) {
      signal.throwIfAborted();
      const text = normalize(page.extractText().text);
      if (!text) {
        unreadablePages++;
        continue;
      }
      characters += text.length;
      if (characters > 800000) throw tooLarge();
      pages.push({
        dataroomDocumentId: id,
        name: document.name,
        page: index + 1,
        versionNumber: version.versionNumber,
        text,
      });
    }
    if (pages.length > before) reviewed++;
  }
  if (!pages.length) throw unavailable;
  return {
    pages,
    coverage: {
      reviewed,
      nonPdfFiles,
      unindexedFiles: documents.length - nonPdfFiles - indexedFiles,
      total: documents.length,
      readablePages: pages.length,
      unreadablePages,
    },
  };
}
