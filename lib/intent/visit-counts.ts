import { Prisma } from "@prisma/client";

import prisma from "@/lib/prisma";

// A separate room or link must never contribute another client's history.
// Compare as of the visit, independent of pagination. The score caps at three.
export async function visitCounts(
  teamId: string,
  documentId: string,
  ids: string[],
) {
  if (!ids.length) return new Map<string, number>();
  const rows = await prisma.$queryRaw<
    { id: string; visits: number }[]
  >(Prisma.sql`
    SELECT v.id, 1 + (
      SELECT COUNT(*)::integer FROM (
        SELECT 1 FROM "View" prior
        WHERE prior."viewerId" = v."viewerId"
          AND prior."teamId" = v."teamId"
          AND prior."documentId" = v."documentId"
          AND prior."linkId" = v."linkId"
          AND prior."dataroomId" IS NOT DISTINCT FROM v."dataroomId"
          AND NOT prior."isArchived"
          AND (prior."viewedAt", prior.id) < (v."viewedAt", v.id)
        LIMIT 2
      ) history
    ) AS visits
    FROM "View" v
    WHERE v.id IN (${Prisma.join(ids)})
      AND v."teamId" = ${teamId} AND v."documentId" = ${documentId}
      AND v."viewerId" IS NOT NULL
  `);
  return new Map(rows.map(({ id, visits }) => [id, visits]));
}
