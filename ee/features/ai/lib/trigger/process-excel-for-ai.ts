import { logger, metadata, task } from "@trigger.dev/sdk";
import path from "path";

import { getFile } from "@/lib/files/get-file";
import { putFileServer } from "@/lib/files/put-file-server";
import { getOpenAI } from "@/lib/openai";
import prisma from "@/lib/prisma";
import { type Spreadsheet, parseWorkbook } from "@/lib/sheet/parse-workbook";
import { processExcelForAIQueue } from "@/lib/trigger/queues";

import type { ProcessFilePayload } from "./types";

/**
 * Convert Excel workbook to Markdown format
 */
function excelToMarkdown(workbook: Spreadsheet[]): string {
  const escape = (value: unknown) =>
    String(value ?? "")
      .replaceAll("|", "\\|")
      .replace(/[\r\n]+/g, " ");

  return workbook
    .map(({ name, rows }) => {
      const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
      const heading = `## ${escape(name)}`;
      if (!width) return `${heading}\n\n*Empty sheet*`;
      const line = (row: unknown[]) =>
        "| " +
        Array.from({ length: width }, (_, column) => escape(row[column])).join(
          " | ",
        ) +
        " |";
      return [
        heading,
        "",
        line(rows[0]),
        line(Array(width).fill("---")),
        ...rows.slice(1).map(line),
      ].join("\n");
    })
    .join("\n\n");
}

/**
 * Process an Excel file for AI indexing
 * Converts Excel to Markdown, saves to S3, then uploads to OpenAI
 */
export const processExcelForAITask = task({
  id: "process-excel-for-ai",
  retry: { maxAttempts: 3 },
  queue: processExcelForAIQueue,
  run: async (
    payload: ProcessFilePayload,
  ): Promise<{ fileId: string; markdownPath?: string }> => {
    const {
      documentId,
      documentVersionId,
      teamId,
      documentName,
      filePath,
      storageType,
    } = payload;

    logger.info("Processing Excel for AI", {
      documentId,
      documentVersionId,
      teamId,
    });

    // Check if fileId already exists
    const version = await prisma.documentVersion.findUnique({
      where: { id: documentVersionId },
      select: { fileId: true },
    });

    if (version?.fileId) {
      logger.info("Excel already processed, reusing fileId", {
        documentId,
        fileId: version.fileId,
      });
      return { fileId: version.fileId };
    }

    metadata.set("status", "retrieving");
    metadata.set("step", "Retrieving Excel file...");
    metadata.set("progress", 10);

    // Get file URL
    const fileUrl = await getFile({
      type: storageType,
      data: filePath,
      isDownload: true,
    });

    // Fetch file
    const response = await fetch(fileUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch Excel file: ${response.statusText}`);
    }

    const buffer = await response.arrayBuffer();

    metadata.set("status", "processing");
    metadata.set("step", "Converting Excel to Markdown...");
    metadata.set("progress", 30);

    // Parse Excel file
    const workbook = await parseWorkbook(buffer, filePath);

    // Convert to markdown
    const markdown = excelToMarkdown(workbook);

    // Add document metadata to markdown
    const fullMarkdown = `# ${documentName}\n\n${markdown}`;

    metadata.set("step", "Saving processed content...");
    metadata.set("progress", 50);

    // Save markdown to S3 alongside original file
    // Derive markdown path from original file path
    const markdownPath = filePath.replace(/\.[^.]+$/, ".ai.md");
    const markdownBuffer = Buffer.from(fullMarkdown, "utf-8");

    // Extract docId from file path
    const match = filePath.match(/(doc_[^\/]+)\//);
    const docId = match ? match[1] : undefined;

    // Save markdown file to S3
    await putFileServer({
      file: {
        name: path.basename(markdownPath),
        type: "text/markdown",
        buffer: markdownBuffer,
      },
      teamId,
      docId,
      restricted: false,
    });

    metadata.set("status", "uploading");
    metadata.set("step", "Uploading to OpenAI...");
    metadata.set("progress", 70);

    // Upload markdown to OpenAI Files
    const file = new File([markdownBuffer], `${documentName}.md`, {
      type: "text/markdown",
    });
    const fileResponse = await getOpenAI().files.create({
      file,
      purpose: "assistants",
    });

    // Update document version with fileId
    await prisma.documentVersion.update({
      where: { id: documentVersionId },
      data: { fileId: fileResponse.id },
    });

    logger.info("Excel processed successfully", {
      documentId,
      fileId: fileResponse.id,
      markdownPath,
    });

    return { fileId: fileResponse.id, markdownPath };
  },
});
