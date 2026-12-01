import { safeBrandMedia } from "./media-url";

export type BrandLogoFields = {
  logo?: string | null;
  hideLogo?: boolean | null;
};

export type ResolvedBrandLogo =
  | { kind: "custom"; src: string }
  | { kind: "papermark" }
  | { kind: "none" };

export function resolveBrandLogo(
  brand?: BrandLogoFields | null,
): ResolvedBrandLogo {
  if (brand?.hideLogo) return { kind: "none" };
  const src = safeBrandMedia(brand?.logo, { preview: true });
  return src ? { kind: "custom", src } : { kind: "papermark" };
}
