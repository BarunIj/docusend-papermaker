import { useTeam } from "@/context/team-context";

import { teamPlanIsDataroomPlusTier } from "@/lib/billing/team-plan-custom-messaging";
import { useFeatureFlags } from "@/lib/hooks/use-feature-flags";

export function useRequestListFeatureEnabled() {
  const teamInfo = useTeam();
  const { isFeatureEnabled } = useFeatureFlags();
  return (
    teamPlanIsDataroomPlusTier(teamInfo?.currentTeam?.plan) ||
    isFeatureEnabled("requestList")
  );
}
