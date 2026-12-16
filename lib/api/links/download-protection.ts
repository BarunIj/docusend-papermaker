import { timingSafeEqual } from "node:crypto";

export const DOWNLOAD_SETUP_ERROR =
  "Protected downloads are unavailable. Ask the administrator to configure the annotation service and storage host.";

type ProtectionOptions = {
  allowDownload?: boolean | null;
  enableScreenshotProtection?: boolean | null;
  enableWatermark?: boolean | null;
};

function storageHosts() {
  return [
    process.env.NEXT_PRIVATE_UPLOAD_DISTRIBUTION_HOST,
    process.env.NEXT_PRIVATE_UPLOAD_DISTRIBUTION_HOST_US,
  ]
    .map((value) => value?.trim().toLowerCase())
    .filter(
      (host): host is string =>
        !!host &&
        host.length <= 253 &&
        host
          .split(".")
          .every((label) =>
            /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
          ),
    );
}

// Called on the server only. Never serialize the returned configuration.
export function annotationService() {
  const key = process.env.INTERNAL_API_KEY?.trim();
  const hosts = storageHosts();
  if (!key || /\s/.test(key) || !hosts.length) return null;
  try {
    const url = new URL(
      "/api/mupdf/annotate-document",
      process.env.NEXTAUTH_URL,
    );
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      url.username ||
      url.password ||
      !(url.protocol === "https:" || (local && url.protocol === "http:"))
    )
      return null;
    return { url: url.href, key, hosts };
  } catch {
    return null;
  }
}

export function protectedDownloadsUnavailable(
  options: ProtectionOptions,
  downloadOnly = false,
) {
  return Boolean(
    (options.allowDownload || downloadOnly) &&
    (options.enableScreenshotProtection || options.enableWatermark) &&
    !annotationService(),
  );
}

export function authorizedAnnotationRequest(
  header: string | undefined,
  key: string,
) {
  if (!header || !key.trim()) return false;
  const supplied = Buffer.from(header);
  const expected = Buffer.from(`Bearer ${key}`);
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

export function allowedSourceUrl(input: string, hosts: string[]) {
  try {
    const url = new URL(input);
    if (
      url.protocol === "https:" &&
      !url.port &&
      !url.username &&
      !url.password &&
      hosts.includes(url.hostname)
    )
      return url;
  } catch {
    // Invalid storage URLs cannot be annotated.
  }
  return null;
}
