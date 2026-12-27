import type { Prisma, VdrTierLevel } from "@prisma/client";

import prisma from "@/lib/prisma";

// Tiers narrow internal rights. They never grant membership or viewer access.
export function clearance(role: string): VdrTierLevel[] {
  if (role === "ADMIN") return ["TIER_1", "TIER_2", "TIER_3"];
  if (role === "MANAGER") return ["TIER_1", "TIER_2"];
  if (role === "MEMBER" || role === "DATAROOM_MEMBER") return ["TIER_1"];
  return [];
}

export function visibleRooms(
  role: string,
  writing = false,
): Prisma.DataroomWhereInput {
  return {
    OR: [
      { tierPolicy: null },
      {
        tierPolicy: {
          tierLevel: { in: clearance(role) },
          ...(writing ? { status: "ACTIVE" } : { status: { not: "ARCHIVED" } }),
        },
      },
    ],
  };
}

export async function canOpenRoom(
  teamId: string,
  id: string,
  role: string,
  method?: string,
) {
  const room = await prisma.dataroom.findUnique({
    where: { id, teamId },
    select: { tierPolicy: { select: { tierLevel: true, status: true } } },
  });
  if (!room) return false;
  const rule = room.tierPolicy;
  if (!rule) return true;
  return (
    clearance(role).includes(rule.tierLevel) &&
    (rule.status === "ACTIVE" ||
      (rule.status === "FROZEN" && (method === "GET" || method === "HEAD")))
  );
}
