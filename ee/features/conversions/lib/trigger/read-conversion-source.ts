import { GetObjectCommand } from "@aws-sdk/client-s3";

import { getTeamS3ClientAndConfig } from "@/lib/files/aws-client";

const MAX_SOURCE_BYTES = 50 * 1024 * 1024;

function validateStorageReference(input: {
  teamId: string;
  documentId: string;
  file: string;
  storageType: "S3_PATH" | "VERCEL_BLOB";
}): URL | null {
  if (input.storageType === "S3_PATH") {
    if (
      !input.file.startsWith(`${input.teamId}/${input.documentId}/`) ||
      input.file.split("/").includes("..")
    )
      throw new Error("File storage scope does not match document");
    return null;
  }
  const url = new URL(input.file);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !/^[a-z0-9-]+\.(?:public|private)\.blob\.vercel-storage\.com$/i.test(
      url.hostname,
    )
  )
    throw new Error("Unsupported Blob storage origin");
  return url;
}

/** The caller must first resolve this reference from an authorized version record. */
export async function readConversionSource(input: {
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
    if (!object.Body || (object.ContentLength ?? 0) > MAX_SOURCE_BYTES)
      throw new Error("File is unavailable or exceeds the conversion limit");
    if (!(Symbol.asyncIterator in object.Body))
      throw new Error("Storage did not return a streaming body");
    const pieces: Buffer[] = [];
    let length = 0;
    try {
      for await (const piece of object.Body as AsyncIterable<Uint8Array>) {
        signal.throwIfAborted();
        length += piece.length;
        if (length > MAX_SOURCE_BYTES)
          throw new Error("File exceeds the conversion limit");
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
    Number(response.headers.get("content-length") ?? 0) > MAX_SOURCE_BYTES
  ) {
    throw new Error("File is unavailable or exceeds the conversion limit");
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
      if (length > MAX_SOURCE_BYTES)
        throw new Error("File exceeds the conversion limit");
      pieces.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(pieces.map((piece) => Buffer.from(piece)));
}
