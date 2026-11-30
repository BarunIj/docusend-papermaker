/** Never accept arbitrary network URLs from an audit request or model output. */
export function validateStorageReference(input: {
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
