import type { Prisma } from "@prisma/client";

import { getFile } from "@/lib/files/get-file";
import prisma from "@/lib/prisma";
import { constructLinkUrl } from "@/lib/utils/link-url";

import {
  type DiligenceContext,
  diligenceDocumentScope,
  getDiligenceContext,
} from "./access";
import { draftWithR38 } from "./r38";
import {
  type DiligenceSource,
  diligenceTerms,
  rankDiligenceSources,
  readPdfPassages,
} from "./retrieve";
import { triageDiligenceQuestion } from "./triage";

const MAX_DOCUMENTS = 8;
const MAX_PDF_BYTES = 16 * 1024 * 1024;
const MAX_PAGES_PER_PDF = 30;
const SEARCH_BUDGET_MS = 12_000;

const pdfFilter = { isPrimary: true, type: "pdf" };
const sourceDocumentFields = {
  id: true,
  document: {
    select: {
      id: true,
      name: true,
      versions: {
        where: pdfFilter,
        orderBy: { versionNumber: "desc" },
        take: 1,
        select: {
          id: true,
          file: true,
          fileSize: true,
          storageType: true,
          versionNumber: true,
        },
      },
    },
  },
} satisfies Prisma.DataroomDocumentSelect;

async function getCandidateDocuments(context: DiligenceContext) {
  const scope = await diligenceDocumentScope(context);
  const where: Prisma.DataroomDocumentWhereInput = {
    AND: [scope, { document: { versions: { some: pdfFilter } } }],
  };
  const queryTerms = [...diligenceTerms(context.question)].slice(0, 8);
  const matches = queryTerms.map((term) => ({
    document: { name: { contains: term, mode: "insensitive" as const } },
  }));
  const [preferred, named] = await Promise.all([
    context.preferredDocumentId
      ? prisma.dataroomDocument.findFirst({
          where: { AND: [where, { id: context.preferredDocumentId }] },
          select: sourceDocumentFields,
        })
      : null,
    matches.length
      ? prisma.dataroomDocument.findMany({
          where: { AND: [where, { OR: matches }] },
          orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
          take: MAX_DOCUMENTS + 1,
          select: sourceDocumentFields,
        })
      : [],
  ]);
  const documents = preferred
    ? [preferred, ...named.filter(({ id }) => id !== preferred.id)]
    : named;

  if (documents.length <= MAX_DOCUMENTS) {
    documents.push(
      ...(await prisma.dataroomDocument.findMany({
        where: {
          AND: [where, { id: { notIn: documents.map(({ id }) => id) } }],
        },
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        take: MAX_DOCUMENTS + 1 - documents.length,
        select: sourceDocumentFields,
      })),
    );
  }
  return documents;
}

async function fetchPdfBytes(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok || !response.body) throw new Error("PDF unavailable");

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    if (Number(response.headers.get("content-length")) > MAX_PDF_BYTES) {
      throw new Error("PDF exceeds search limit");
    }
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.byteLength;
      if (length > MAX_PDF_BYTES) throw new Error("PDF exceeds search limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function filterCurrentSources(
  context: DiligenceContext,
  sources: DiligenceSource[],
): Promise<DiligenceSource[]> {
  if (sources.length === 0) return [];

  const scope = await diligenceDocumentScope(context);
  const documents = await prisma.dataroomDocument.findMany({
    where: {
      AND: [
        scope,
        { id: { in: sources.map(({ roomDocumentId }) => roomDocumentId) } },
      ],
    },
    select: {
      id: true,
      document: {
        select: {
          versions: { where: pdfFilter, select: { id: true } },
        },
      },
    },
  });
  const current = new Map(
    documents.map(({ id, document }) => [id, document.versions[0]?.id]),
  );
  return sources.filter(
    ({ roomDocumentId, versionId }) =>
      current.get(roomDocumentId) === versionId,
  );
}

export function diligenceCitationUrl(
  link: string,
  source: Pick<DiligenceSource, "roomDocumentId" | "page" | "versionId">,
): string {
  const url = new URL(link);
  url.pathname = `${url.pathname.replace(/\/$/, "")}/d/${encodeURIComponent(source.roomDocumentId)}`;
  url.searchParams.set("p", String(source.page));
  url.searchParams.set("citationVersion", source.versionId);
  return url.toString();
}

export async function getDiligenceDraft(scope: {
  teamId: string;
  dataroomId: string;
  conversationId: string;
}) {
  const context = await getDiligenceContext(scope);
  if (!context) return null;

  const deadline = Date.now() + SEARCH_BUDGET_MS;
  const documents = await getCandidateDocuments(context);
  const passages: DiligenceSource[] = [];
  let searched = 0;
  let partial = documents.length > MAX_DOCUMENTS;
  for (const { id, document } of documents.slice(0, MAX_DOCUMENTS)) {
    const timeRemaining = deadline - Date.now();
    if (timeRemaining <= 0) {
      partial = true;
      break;
    }
    const version = document.versions[0];
    if (!version || (version.fileSize && version.fileSize > MAX_PDF_BYTES)) {
      partial = true;
      continue;
    }

    try {
      if (
        version.storageType === "S3_PATH" &&
        (!version.file.startsWith(scope.teamId + "/") ||
          version.file.split("/").includes(".."))
      ) {
        throw new Error("Invalid document key");
      }
      const url = await getFile({
        type: version.storageType,
        data: version.file,
        isDownload: true,
      });
      if (version.storageType === "VERCEL_BLOB") {
        const target = new URL(url);
        if (
          target.protocol !== "https:" ||
          !target.hostname.endsWith(".blob.vercel-storage.com") ||
          target.port ||
          target.username ||
          target.password
        ) {
          throw new Error("Invalid document location");
        }
      }
      const bytes = await fetchPdfBytes(
        url,
        AbortSignal.timeout(Math.min(timeRemaining, 3_000)),
      );
      const preferredPage =
        id === context.preferredDocumentId &&
        version.versionNumber === context.preferredVersion
          ? context.preferredPage
          : null;
      const result = await readPdfPassages(
        bytes,
        MAX_PAGES_PER_PDF,
        preferredPage,
        deadline,
      );
      if (result.pagesRead > 0) searched++;
      partial ||= result.partial || result.passages.length === 0;
      for (const passage of result.passages) {
        passages.push({
          ...passage,
          roomDocumentId: id,
          documentName: document.name,
          versionId: version.id,
          versionNumber: version.versionNumber,
        });
      }
    } catch {
      partial = true;
    }
  }

  const latest = await getDiligenceContext(scope);
  if (
    !latest ||
    latest.questionId !== context.questionId ||
    latest.question !== context.question
  )
    return null;

  const candidates = rankDiligenceSources(context.question, passages);
  const eligible = await filterCurrentSources(latest, candidates);
  const useGateway =
    eligible.length > 0 &&
    latest.link.enableAIAgents &&
    latest.link.team?.agentsEnabled &&
    latest.link.dataroom?.agentsEnabled;
  const ranked = useGateway
    ? await draftWithR38(context.question, eligible)
    : null;
  const selected = (ranked ?? eligible).slice(0, 3);
  // A gateway timeout also crosses the authorization boundary. Revalidate
  // the local fallback even when the provider did not return a ranking.
  const resolved = useGateway ? await getDiligenceContext(scope) : latest;
  if (
    !resolved ||
    resolved.questionId !== context.questionId ||
    resolved.question !== context.question
  )
    return null;

  const fresh = useGateway
    ? await filterCurrentSources(resolved, selected)
    : selected;
  const linkUrl = constructLinkUrl(resolved.link);
  return {
    ...triageDiligenceQuestion(context.question),
    questionId: context.questionId,
    searched,
    partial:
      partial ||
      eligible.length !== candidates.length ||
      fresh.length !== selected.length,
    citations: fresh.map((source) => ({
      ...source,
      href: diligenceCitationUrl(linkUrl, source),
    })),
  };
}

export type DiligenceDraft = NonNullable<
  Awaited<ReturnType<typeof getDiligenceDraft>>
>;
