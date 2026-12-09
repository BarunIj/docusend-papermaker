import { siteUrl } from "@/lib/site-url";

import { safeBrandMedia } from "./media-url";

export const NO_DATAROOM_BANNER = "no-banner";
export type DataroomBannerKind = "none" | "image" | "video" | "youtube";
type Banner =
  | { kind: "none"; src: null; youtubeId?: never }
  | { kind: "image" | "video"; src: string; youtubeId?: never }
  | { kind: "youtube"; src: string; youtubeId: string };

export function classifyDataroomBanner(
  input: string | null | undefined,
): Banner {
  const src = safeBrandMedia(input, { preview: true });
  if (!src) return { kind: "none", src: null };
  const url = new URL(src, siteUrl);
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  let youtubeId: string | null = null;
  if (host === "youtu.be") youtubeId = url.pathname.slice(1);
  if (["youtube.com", "m.youtube.com", "youtube-nocookie.com"].includes(host)) {
    youtubeId =
      url.pathname === "/watch"
        ? url.searchParams.get("v")
        : (/^\/(?:embed|shorts)\/([^/]+)\/?$/.exec(url.pathname)?.[1] ?? null);
  }
  if (youtubeId && /^[A-Za-z0-9_-]{11}$/.test(youtubeId)) {
    return { kind: "youtube", src, youtubeId };
  }
  return /\.(?:mp4|webm|ogv|mov)$/i.test(url.pathname)
    ? { kind: "video", src }
    : { kind: "image", src };
}
