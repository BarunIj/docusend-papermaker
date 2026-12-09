import { isTeamPaused } from "@/ee/features/billing/cancellation/lib/is-team-paused";
import type { Prisma } from "@prisma/client";

import prisma from "@/lib/prisma";

export async function getPlanAdminTeams(
  userId: string,
  plan: "datarooms-premium" | "datarooms-unlimited",
  db: Pick<Prisma.TransactionClient, "userTeam"> = prisma,
) {
  const memberships = await db.userTeam.findMany({
    where: {
      userId,
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
      team: { plan: { in: [plan, `${plan}+old`] } },
    },
    select: {
      team: {
        select: {
          subscriptionId: true,
          endsAt: true,
          pausedAt: true,
          pauseStartsAt: true,
          pauseEndsAt: true,
        },
      },
    },
  });
  return memberships.map(({ team }) => team);
}

export function hasProvisioningEntitlement(
  teams: Awaited<ReturnType<typeof getPlanAdminTeams>>,
  now = new Date(),
) {
  // Teams provisioned under this entitlement have no independent Stripe
  // subscription. They must not keep granting new teams after it expires.
  return teams.some(
    (team) =>
      Boolean(team.subscriptionId) &&
      Boolean(team.endsAt && team.endsAt > now) &&
      !isTeamPaused(team),
  );
}
