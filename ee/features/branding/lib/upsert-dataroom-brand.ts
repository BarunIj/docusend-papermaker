import type { Prisma } from "@prisma/client";

import prisma from "@/lib/prisma";

export function upsertDataroomBrandAndClearInherited({
  dataroomId,
  teamId,
  data,
}: {
  dataroomId: string;
  teamId: string;
  data: Omit<Prisma.DataroomBrandUncheckedCreateInput, "id" | "dataroomId">;
}) {
  return prisma.$transaction(async (tx) => {
    await tx.dataroom.update({
      where: { id: dataroomId, teamId },
      data: { brandId: null },
    });
    return tx.dataroomBrand.upsert({
      where: { dataroomId },
      create: { ...data, dataroomId },
      update: data,
    });
  });
}
