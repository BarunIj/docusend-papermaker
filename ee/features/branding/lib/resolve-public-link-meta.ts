import { safeBrandMedia } from "./media-url";

export type ResolvedPublicLinkMeta = {
  enableCustomMetatag: boolean;
  metaTitle: string | null;
  metaDescription: string | null;
  metaImage: string | null;
  metaFavicon: string;
};

type BrandMeta = {
  customLinkPreviewEnabled: boolean;
  linkPreviewTitle: string | null;
  linkPreviewDescription: string | null;
  linkPreviewImage: string | null;
  linkPreviewFavicon: string | null;
};

export function resolvePublicLinkMeta({
  link,
  teamBrand,
  dataroomBrand,
  defaultTitle,
}: {
  link: Omit<ResolvedPublicLinkMeta, "metaFavicon"> & {
    metaFavicon: string | null;
  };
  teamBrand?: BrandMeta | null;
  dataroomBrand?: BrandMeta | null;
  defaultTitle: string;
}): ResolvedPublicLinkMeta {
  const team = teamBrand?.customLinkPreviewEnabled ? teamBrand : null;
  const room = dataroomBrand?.customLinkPreviewEnabled ? dataroomBrand : null;
  const explicit = link.enableCustomMetatag ? link : null;
  return {
    enableCustomMetatag: Boolean(explicit || room || team),
    metaTitle:
      explicit?.metaTitle?.trim() ||
      room?.linkPreviewTitle?.trim() ||
      team?.linkPreviewTitle?.trim() ||
      defaultTitle,
    metaDescription:
      explicit?.metaDescription?.trim() ||
      room?.linkPreviewDescription?.trim() ||
      team?.linkPreviewDescription?.trim() ||
      null,
    metaImage:
      safeBrandMedia(explicit?.metaImage) ||
      safeBrandMedia(room?.linkPreviewImage) ||
      safeBrandMedia(team?.linkPreviewImage),
    metaFavicon:
      safeBrandMedia(explicit?.metaFavicon) ||
      safeBrandMedia(room?.linkPreviewFavicon) ||
      safeBrandMedia(team?.linkPreviewFavicon) ||
      "/favicon.ico",
  };
}
