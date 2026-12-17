import { useRouter } from "next/router";

import { useTeam } from "@/context/team-context";

import { BuyerEngagementPanel } from "@/components/datarooms/buyer-engagement";
import AppLayout from "@/components/layouts/app";

export default function BuyerEngagementPage() {
  const { id } = useRouter().query;
  const teamId = useTeam()?.currentTeam?.id;
  const endpoint =
    teamId && typeof id === "string"
      ? `/api/teams/${teamId}/datarooms/${id}/buyer-engagement`
      : null;

  return (
    <AppLayout>
      <div className="mx-2 mb-10 mt-4 px-1 sm:mx-3 md:mx-5 md:mt-5 lg:mx-7 lg:mt-8 xl:mx-10">
        {endpoint ? (
          <BuyerEngagementPanel endpoint={endpoint} key={endpoint} />
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            Loading data room…
          </p>
        )}
      </div>
    </AppLayout>
  );
}
