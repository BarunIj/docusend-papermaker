import { HeadObjectCommand } from "@aws-sdk/client-s3";

import { getTeamS3ClientAndConfig } from "@/lib/files/aws-client";
import { getSupportedContentType } from "@/lib/utils/get-content-type";

type UploadContext = {
  teamId: string;
  taskId: string;
  viewerId: string;
  linkId: string;
  dataroomId: string;
};

export function isScopedUploadKey(key: unknown, teamId: string): key is string {
  if (typeof key !== "string" || key.length > 1024) return false;
  const parts = key.split("/");
  if (parts.length !== 3) return false;
  const [team, documentId, filename] = parts;
  return (
    team === teamId &&
    /^doc_[1-9A-HJ-NP-Za-km-z]+$/.test(documentId) &&
    !!filename &&
    filename !== "." &&
    filename !== ".." &&
    !/[\\\u0000-\u001f\u007f]/.test(filename)
  );
}

export function matchesCompletedUpload(
  metadata: Record<string, string> | undefined,
  context: UploadContext,
) {
  return (
    metadata?.["task-id"] === context.taskId &&
    metadata["viewer-id"] === context.viewerId &&
    metadata["link-id"] === context.linkId &&
    metadata["dataroom-id"] === context.dataroomId
  );
}

export async function getVerifiedTaskFile(
  key: unknown,
  storageType: unknown,
  context: UploadContext,
) {
  if (storageType !== "S3_PATH" || !isScopedUploadKey(key, context.teamId)) {
    return null;
  }
  const { client, config } = await getTeamS3ClientAndConfig(context.teamId);
  const result = await client.send(
    new HeadObjectCommand({ Bucket: config.bucket, Key: key }),
    { abortSignal: AbortSignal.timeout(10_000) },
  );
  if (!matchesCompletedUpload(result.Metadata, context)) return null;

  const fileSize = result.ContentLength;
  const contentType = result.ContentType ?? "";
  const supportedFileType = getSupportedContentType(contentType);
  if (!fileSize || fileSize > 2 * 1024 ** 3 || !supportedFileType) return null;
  return {
    key,
    storageType: "S3_PATH" as const,
    fileSize,
    contentType,
    supportedFileType,
  };
}
