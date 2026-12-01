import type { Prisma } from "@prisma/client";

import {
  getPlanAdminTeams,
  hasProvisioningEntitlement,
} from "./team-entitlement";

export async function canCreateUnlimitedTeam(
  userId: string,
  db?: Pick<Prisma.TransactionClient, "userTeam">,
) {
  return hasProvisioningEntitlement(
    await getPlanAdminTeams(userId, "datarooms-unlimited", db),
  );
}
