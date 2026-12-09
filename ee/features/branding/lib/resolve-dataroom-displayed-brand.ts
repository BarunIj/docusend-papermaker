import type { Brand, DataroomBrand } from "@prisma/client";

export const CUSTOM_DATAROOM_BRAND = "custom-dataroom-brand";
export const CUSTOM_DATAROOM_BRAND_LABEL = "Custom data room brand";

export function inheritsTeamBrand({
  linkBrandId,
  dataroomBrandId,
  hasDataroomBrand,
}: {
  linkBrandId?: string | null;
  dataroomBrandId?: string | null;
  hasDataroomBrand: boolean;
}) {
  return Boolean(linkBrandId || dataroomBrandId) || !hasDataroomBrand;
}

export function resolveDisplayedDataroomBrand({
  dataroomBrand,
  teamBrand,
  inheritTeamBrand,
}: {
  dataroomBrand?: Partial<DataroomBrand> | null;
  teamBrand?: Partial<Brand> | null;
  inheritTeamBrand: boolean;
}): Partial<DataroomBrand> | null {
  if (inheritTeamBrand || !dataroomBrand) {
    if (!teamBrand) return dataroomBrand ?? null;
    return {
      ...teamBrand,
      defaultLanguage:
        dataroomBrand?.defaultLanguage ?? teamBrand.defaultLanguage,
    };
  }

  return {
    ...dataroomBrand,
    hideLogo: dataroomBrand.hideLogo ?? teamBrand?.hideLogo ?? false,
    accentButtonColor:
      dataroomBrand.accentButtonColor ?? teamBrand?.accentButtonColor,
    ctaLabel: dataroomBrand.ctaLabel ?? teamBrand?.ctaLabel,
    ctaUrl: dataroomBrand.ctaUrl ?? teamBrand?.ctaUrl,
  };
}
