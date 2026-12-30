import { useTeam } from "@/context/team-context";
import useSWR from "swr";
import { z } from "zod";

import { usePlan } from "@/lib/swr/use-billing";
import { fetcher } from "@/lib/utils";

import type { configSchema } from "./server";
import { hasCapacity } from "./usage";

export type LimitProps = z.infer<typeof configSchema> & {
  usage: {
    documents: number;
    links: number;
    users: number;
    datarooms: number;
    domains: number;
  };
  dataroomUpload: boolean;
};

export function useLimits() {
  const teamInfo = useTeam();
  const { isFree, isTrial, isPaused } = usePlan();
  const teamId = teamInfo?.currentTeam?.id;

  const { data, error } = useSWR<LimitProps | null>(
    teamId && `/api/teams/${teamId}/limits`,
    fetcher,
    {
      dedupingInterval: 30000,
    },
  );

  const canAddDocuments = hasCapacity(data?.usage.documents, data?.documents);
  const canAddLinks = hasCapacity(data?.usage.links, data?.links);
  const canAddUsers = hasCapacity(data?.usage.users, data?.users);
  const showUpgradePlanModal =
    (isFree && !isTrial) || (isTrial && !canAddUsers);

  return {
    showUpgradePlanModal,
    limits: data,
    canAddDocuments,
    canAddLinks,
    canAddUsers,
    isPaused,
    error,
    loading: !data && !error,
  };
}
