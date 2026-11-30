import { GetObjectCommand } from "@aws-sdk/client-s3";

import { getTeamS3ClientAndConfig } from "@/lib/files/aws-client";
import prisma from "@/lib/prisma";

import { canProcessAuditMembership } from "../jobs/lifecycle";
import {
  INGESTION_LIMITS,
  extractSourceDocument,
  inferSourceContentType,
} from "./extract-source";
import { isLocalOcrEnabled } from "./ocr";
import { validateStorageReference } from "./policy";

/** Shared by on-demand version comparison and the audit workflow. Never accepts a client storage URL. */
export async function extractVersionSource(input: {
  teamId: string;
  dataroomId: string;
  documentId: string;
  versionId: string;
  actorId: string;
}) {
  const requireAccess = async () => {
    const [member, assignment, version] = await Promise.all([
      prisma.userTeam.findUnique({
        where: {
          userId_teamId: { userId: input.actorId, teamId: input.teamId },
        },
        select: { role: true, status: true, blockedAt: true },
      }),
      prisma.userDataroom.findFirst({
        where: {
          userId: input.actorId,
          teamId: input.teamId,
          dataroomId: input.dataroomId,
        },
        select: { userId: true },
      }),
      prisma.documentVersion.findFirst({
        where: {
          id: input.versionId,
          documentId: input.documentId,
          document: {
            teamId: input.teamId,
            datarooms: {
              some: {
                dataroomId: input.dataroomId,
                dataroom: { teamId: input.teamId },
              },
            },
          },
        },
        include: { document: { select: { name: true } } },
      }),
    ]);
    if (!version || !canProcessAuditMembership(member, Boolean(assignment)))
      throw new Error("Document access denied");
    return version;
  };
  const version = await requireAccess();
  const bytes = await readAuthorizedVersionFile({
    teamId: input.teamId,
    documentId: input.documentId,
    file: version.originalFile || version.file,
    storageType: version.storageType,
  });
  const source = await extractSourceDocument(
    {
      bytes,
      contentType: inferSourceContentType(
        bytes,
        version.originalFile || version.file,
        version.contentType,
      ),
      documentId: input.documentId,
      versionId: input.versionId,
      documentName: version.document.name,
    },
    { localOcr: isLocalOcrEnabled() },
  );
  const current = await requireAccess();
  if (
    current.file !== version.file ||
    current.originalFile !== version.originalFile ||
    current.updatedAt.getTime() !== version.updatedAt.getTime()
  )
    throw new Error("Document version changed during extraction");
  return source;
}

/** The caller must first resolve this reference from an authorized version record. */
export async function readAuthorizedVersionFile(input: {
  teamId: string;
  documentId: string;
  file: string;
  storageType: "S3_PATH" | "VERCEL_BLOB";
  signal?: AbortSignal;
}): Promise<Uint8Array> {
  const url = validateStorageReference(input);
  const signal = input.signal
    ? AbortSignal.any([input.signal, AbortSignal.timeout(60_000)])
    : AbortSignal.timeout(60_000);
  if (input.storageType === "S3_PATH") {
    // Storage keys are tenant/document-prefixed by existing upload services.
    const { client, config } = await getTeamS3ClientAndConfig(input.teamId);
    const object = await client.send(
      new GetObjectCommand({ Bucket: config.bucket, Key: input.file }),
      { abortSignal: signal },
    );
    if (!object.Body || (object.ContentLength ?? 0) > INGESTION_LIMITS.bytes)
      throw new Error("File is unavailable or exceeds the ingestion limit");
    if (!(Symbol.asyncIterator in object.Body))
      throw new Error("Storage did not return a streaming body");
    const pieces: Buffer[] = [];
    let length = 0;
    try {
      for await (const piece of object.Body as AsyncIterable<Uint8Array>) {
        signal.throwIfAborted();
        length += piece.length;
        if (length > INGESTION_LIMITS.bytes)
          throw new Error("File exceeds the ingestion limit");
        pieces.push(Buffer.from(piece));
      }
    } finally {
      if ("destroy" in object.Body && typeof object.Body.destroy === "function")
        object.Body.destroy();
    }
    return Buffer.concat(pieces);
  }
  if (!url) throw new Error("Unsupported Blob storage reference");
  const privateBlob = url.hostname.includes(".private.blob.");
  if (privateBlob && !process.env.BLOB_READ_WRITE_TOKEN)
    throw new Error("Private Blob storage token is not configured");
  const response = await fetch(url, {
    redirect: "error",
    signal,
    ...(privateBlob && {
      headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
    }),
  });
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get("content-length") ?? 0) > INGESTION_LIMITS.bytes
  ) {
    throw new Error("File is unavailable or exceeds the ingestion limit");
  }
  const reader = response.body.getReader();
  const pieces: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > INGESTION_LIMITS.bytes)
        throw new Error("File exceeds the ingestion limit");
      pieces.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(pieces.map((piece) => Buffer.from(piece)));
}
