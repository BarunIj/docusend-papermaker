import type { Prisma } from "@prisma/client";

import {
  getPlanAdminTeams,
  hasProvisioningEntitlement,
} from "./team-entitlement";

export const PREMIUM_TEAM_LIMIT = 5;

export async function getPremiumTeamEligibility(
  userId: string,
  db?: Pick<Prisma.TransactionClient, "userTeam">,
) {
  const teams = await getPlanAdminTeams(userId, "datarooms-premium", db);
  const isPremiumAdmin = hasProvisioningEntitlement(teams);
  return {
    isPremiumAdmin,
    canCreate: isPremiumAdmin && teams.length < PREMIUM_TEAM_LIMIT,
  };
}
