import type { Brand } from "@prisma/client";

import prisma from "@/lib/prisma";
import {
  clearCachedBrandLogo,
  writeCachedBrandLogo,
} from "@/lib/redis/brand-logo-cache";

export async function deleteTeamBrand({
  teamId,
  brand,
}: {
  teamId: string;
  brand: Pick<Brand, "id" | "teamId">;
}) {
  if (brand.teamId !== teamId) throw new Error("Brand is outside this team");
  const replacement = await prisma.$transaction(async (tx) => {
    await tx.brand.delete({ where: { id: brand.id, teamId } });
    const team = await tx.team.findUnique({
      where: { id: teamId },
      select: { defaultBrandId: true },
    });
    if (team?.defaultBrandId) return undefined;
    const next = await tx.brand.findFirst({
      where: { teamId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    if (next)
      await tx.team.update({
        where: { id: teamId },
        data: { defaultBrandId: next.id },
      });
    return next;
  });

  if (replacement) await writeCachedBrandLogo(teamId, replacement);
  else if (replacement === null) await clearCachedBrandLogo(teamId);
}
