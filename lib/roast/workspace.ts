import type { Team } from "@/lib/types";

// A failed revalidation can leave a cached team in SWR. Require a successful
// lookup before offering to upload a private PDF to that team.
export function reviewWorkspace(
  teams: Team[] | undefined,
  currentTeamId: string | null,
  loading: boolean,
  error: unknown,
) {
  if (loading) return { status: "loading" } as const;
  if (
    error ||
    !Array.isArray(teams) ||
    teams.some((team) => !team?.id || !team.name)
  ) {
    return { status: "error" } as const;
  }
  if (!teams.length) return { status: "empty" } as const;
  return {
    status: "ready",
    teams,
    currentTeam: teams.find((team) => team.id === currentTeamId) ?? teams[0],
  } as const;
}
