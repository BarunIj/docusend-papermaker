import type { Prisma } from "@prisma/client";

import prisma from "@/lib/prisma";

export const teamBrandOgSelect = {
  customLinkPreviewEnabled: true,
  linkPreviewTitle: true,
  linkPreviewDescription: true,
  linkPreviewImage: true,
  linkPreviewFavicon: true,
} satisfies Prisma.BrandSelect;

export const teamBrandViewerSelect = {
  logo: true,
  hideLogo: true,
  banner: true,
  brandColor: true,
  accentColor: true,
  accentButtonColor: true,
  applyAccentColorToDataroomView: true,
  welcomeMessage: true,
  ctaLabel: true,
  ctaUrl: true,
  privacyPolicyUrl: true,
  cardLayout: true,
  showFolderTree: true,
  viewerLayoutPreset: true,
  viewerHeaderStyle: true,
  hideFolderIconsInMain: true,
  defaultLanguage: true,
} satisfies Prisma.BrandSelect;

export const teamBrandWorkflowSelect = {
  logo: true,
  hideLogo: true,
  brandColor: true,
  accentColor: true,
  accentButtonColor: true,
  welcomeMessage: true,
  privacyPolicyUrl: true,
  defaultLanguage: true,
} satisfies Prisma.BrandSelect;

export async function resolveOwnedBrandId(
  teamId: string,
  brandId: string | null | undefined,
) {
  if (!brandId) return null;
  const brand = await prisma.brand.findFirst({
    where: { teamId, id: brandId },
    select: { id: true },
  });
  return brand?.id ?? null;
}

async function readDefaultBrand(teamId: string, tx: Prisma.TransactionClient) {
  const team = await tx.team.findUnique({
    where: { id: teamId },
    select: { defaultBrandId: true },
  });
  if (!team) return null;

  if (team.defaultBrandId) {
    const brand = await tx.brand.findFirst({
      where: { teamId, id: team.defaultBrandId },
    });
    if (brand) return brand;
  }

  return tx.brand.findFirst({
    where: { teamId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

export function findDefaultBrand(teamId: string) {
  return readDefaultBrand(teamId, prisma);
}

export async function resolveDefaultBrandId(teamId: string) {
  return (await findDefaultBrand(teamId))?.id ?? null;
}

export async function resolveBaseBrand<S extends Prisma.BrandSelect>({
  teamId,
  linkBrandId,
  dataroomBrandId,
  select,
}: {
  teamId: string;
  linkBrandId?: string | null;
  dataroomBrandId?: string | null;
  select: S;
}): Promise<Prisma.BrandGetPayload<{ select: S }> | null> {
  const candidates = [
    ...new Set(
      [linkBrandId, dataroomBrandId].filter((id): id is string => Boolean(id)),
    ),
  ];
  for (const id of candidates) {
    const brand = await prisma.brand.findFirst({
      where: { teamId, id },
      select,
    });
    if (brand) return brand;
  }
  const defaultBrandId = await resolveDefaultBrandId(teamId);
  if (!defaultBrandId) return null;
  return prisma.brand.findFirst({
    where: { teamId, id: defaultBrandId },
    select,
  });
}

export async function persistDefaultBrand({
  teamId,
  create,
  update,
}: {
  teamId: string;
  create: Omit<Prisma.BrandUncheckedCreateInput, "id">;
  update: Omit<Prisma.BrandUncheckedUpdateInput, "id" | "teamId">;
}) {
  return prisma.$transaction(async (tx) => {
    const prior = await readDefaultBrand(teamId, tx);
    const brand = prior
      ? await tx.brand.update({ where: { id: prior.id, teamId }, data: update })
      : await tx.brand.create({ data: { ...create, teamId } });
    await tx.team.update({
      where: { id: teamId },
      data: { defaultBrandId: brand.id },
    });
    return brand;
  });
}
