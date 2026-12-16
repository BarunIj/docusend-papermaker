export const CLIENT_UPLOAD_QUERY = "request";

export function getClientUploadRequestId(value: unknown): string | null {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
    ? value
    : null;
}

export function buildClientUploadLink(
  linkUrl: string,
  requestId: string,
): string {
  const url = new URL(linkUrl);
  url.searchParams.set(CLIENT_UPLOAD_QUERY, requestId);
  return url.toString();
}
