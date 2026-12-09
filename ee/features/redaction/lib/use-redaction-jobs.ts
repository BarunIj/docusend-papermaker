import { useTeam } from "@/context/team-context";
import useSWR from "swr";

import { fetcher } from "@/lib/utils";

import type { RedactionJobSummary } from "./types";

export function useRedactionJobs(documentId: string, jobId?: string) {
  const teamId = useTeam()?.currentTeam?.id;
  const path = teamId
    ? `/api/teams/${encodeURIComponent(teamId)}/documents/${encodeURIComponent(documentId)}/redactions`
    : null;
  const url =
    path && jobId ? `${path}?jobId=${encodeURIComponent(jobId)}` : path;
  return useSWR<{ jobs: RedactionJobSummary[] }>(url, fetcher, {
    shouldRetryOnError: false,
  });
}
