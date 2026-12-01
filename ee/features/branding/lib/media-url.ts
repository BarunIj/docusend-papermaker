/** URLs are rendered in media elements and metadata, never passed to server-side fetch. */
export function safeBrandMedia(
  value: string | null | undefined,
  options: { preview?: boolean } = {},
): string | null {
  const source = value?.trim();
  if (!source || source.length > 8192) return null;
  if (/^\/(?!\/)[^\\\x00-\x1f]*$/.test(source)) return source;
  try {
    const url = new URL(source);
    if (url.protocol === "https:" && !url.username && !url.password)
      return url.href;
    if (options.preview && url.protocol === "blob:") return source;
  } catch {
    return null;
  }
  return null;
}
