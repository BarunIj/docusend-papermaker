import { useRouter } from "next/router";

import { useTeam } from "@/context/team-context";

import { ReadinessPanel } from "@/components/datarooms/readiness/readiness-panel";
import AppLayout from "@/components/layouts/app";

export default function DataroomReadinessPage() {
  const { id } = useRouter().query;
  const teamId = useTeam()?.currentTeam?.id;
  const endpoint =
    teamId && typeof id === "string"
      ? `/api/teams/${teamId}/datarooms/${id}/readiness`
      : null;

  return (
    <AppLayout>
      <div className="mx-2 mb-10 mt-4 px-1 sm:mx-3 md:mx-5 md:mt-5 lg:mx-7 lg:mt-8 xl:mx-10">
        {endpoint ? (
          <ReadinessPanel key={endpoint} endpoint={endpoint} />
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            Loading data room…
          </p>
        )}
      </div>
    </AppLayout>
  );
}
