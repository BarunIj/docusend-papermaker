import { safeBrandMedia } from "./media-url";

export const AUTO_FILL_NOT_FOUND_MESSAGE = "No brand assets found at this URL.";

export function autoFillHasBrandAssets(
  data: unknown,
  { allowBanner }: { allowBanner: boolean },
): boolean {
  if (!data || typeof data !== "object") return false;
  const assets = data as Record<string, unknown>;
  if (typeof assets.logo === "string" && safeBrandMedia(assets.logo))
    return true;
  if (
    allowBanner &&
    typeof assets.banner === "string" &&
    safeBrandMedia(assets.banner)
  )
    return true;
  return ["brandColor", "accentColor", "accentButtonColor"].some((key) => {
    const value = assets[key];
    return (
      typeof value === "string" && /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(value)
    );
  });
}
