import Link from "next/link";

import { useState } from "react";

import { useTeam } from "@/context/team-context";
import { ArrowUpRight, Copy, Link2 } from "lucide-react";
import { getSession, useSession } from "next-auth/react";
import useSWR from "swr";

import { isS3Transport } from "@/lib/files/transport";
import type { createReviewLink } from "@/lib/roast/share";
import { reviewWorkspace } from "@/lib/roast/workspace";
import type { Team } from "@/lib/types";
import { fetcher } from "@/lib/utils";

import { Button } from "@/components/ui/button";

export function ShareLink({
  file,
  pageCount,
  busy,
  setBusy,
}: {
  file: File;
  pageCount: number;
  busy: boolean;
  setBusy: (value: boolean) => void;
}) {
  const { data: session, status } = useSession();
  const { currentTeamId, setCurrentTeam } = useTeam();
  const [loginStarted, setLoginStarted] = useState(0);

  // A signed-out NextAuth tab can miss the storage event from the sign-in tab.
  // Recheck its cookie on focus and briefly while visible after a sign-in attempt.
  const { data: returnedSession, mutate: checkSession } = useSWR(
    loginStarted && !session ? ["roast-sign-in", loginStarted] : null,
    () => getSession({ broadcast: false }),
    {
      dedupingInterval: 0,
      focusThrottleInterval: 0,
      refreshInterval: (value) =>
        !value && Date.now() - loginStarted < 60_000 ? 3000 : 0,
    },
  );
  const {
    data: teams,
    error: teamsError,
    isLoading,
    isValidating,
    mutate: refreshTeams,
  } = useSWR<Team[]>(
    session || returnedSession ? "/api/teams" : null,
    fetcher,
    { focusThrottleInterval: 0 },
  );
  const workspace = reviewWorkspace(
    teams,
    currentTeamId,
    status === "loading" || isLoading,
    teamsError,
  );
  const [link, setLink] =
    useState<Awaited<ReturnType<typeof createReviewLink>>>();
  const [error, setError] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");

  async function share() {
    if (workspace.status !== "ready" || busy || link) return;
    const { currentTeam } = workspace;
    setBusy(true);
    setError(false);
    try {
      // Analytics reads the active team from context, including after a new sign-in.
      if (currentTeamId !== currentTeam.id) setCurrentTeam(currentTeam);
      const { createReviewLink } = await import("@/lib/roast/share");
      setLink(await createReviewLink(file, currentTeam.id, pageCount));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  if (!isS3Transport()) {
    return (
      <p role="status" className="text-sm text-zinc-600">
        Link sharing is unavailable. Ask the site administrator to enable S3
        uploads. You can still read your review below.
      </p>
    );
  }

  if (status === "unauthenticated" && !returnedSession) {
    // Keep this tab and its in-memory File alive through OAuth or email verification.
    return (
      <div className="space-y-2">
        <Button
          asChild
          className="w-full bg-zinc-950 text-white hover:bg-zinc-800"
        >
          <a
            href="/login?next=%2Froast%3FsignedIn%3D1"
            onClick={() => setLoginStarted(Date.now())}
            target="_blank"
            rel="noopener noreferrer"
          >
            Sign in to create a trackable link <ArrowUpRight />
          </a>
        </Button>
        <p className="text-xs leading-5 text-zinc-600">
          Sign-in opens in a new tab. Return here to share without choosing your
          PDF again.
        </p>
        {loginStarted > 0 && (
          <button
            type="button"
            className="text-sm underline"
            onClick={() => void checkSession()}
          >
            I’ve signed in
          </button>
        )}
      </div>
    );
  }

  if (link) {
    return (
      <div className="space-y-3">
        <p role="status" className="text-sm font-medium text-emerald-800">
          Your trackable link is ready
        </p>
        <div className="flex gap-2">
          <input
            aria-label="Trackable link"
            className="min-w-0 flex-1 rounded-md border bg-white px-3 text-sm"
            readOnly
            value={link.url}
            onFocus={(event) => event.target.select()}
          />
          <Button
            aria-label="Copy link"
            size="icon"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link.url);
                setCopyStatus("Link copied.");
              } catch {
                setCopyStatus("Select the link and copy it manually.");
              }
            }}
          >
            <Copy />
          </Button>
        </div>
        <p role="status" className="text-xs">
          {copyStatus}
        </p>
        <Link
          href={link.analytics}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm font-medium underline underline-offset-4"
        >
          View document analytics
        </Link>
      </div>
    );
  }

  if (workspace.status === "loading") {
    return (
      <p role="status" className="text-sm text-zinc-600">
        Loading your workspace…
      </p>
    );
  }

  if (workspace.status !== "ready") {
    const failed = workspace.status === "error";
    return (
      <div className="space-y-2 text-sm text-zinc-600">
        {failed ? (
          <p role="alert">
            We couldn’t load your workspace. Your PDF and review are still here.
          </p>
        ) : (
          <p role="status">
            No workspace found. Open{" "}
            <Link
              href="/documents"
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
            >
              Documents
            </Link>{" "}
            in a new tab to set up your workspace, then return here.
          </p>
        )}
        <Button
          variant="outline"
          type="button"
          disabled={isValidating}
          onClick={() => void refreshTeams()}
        >
          {isValidating ? "Checking…" : failed ? "Retry" : "Check again"}
        </Button>
      </div>
    );
  }

  const { currentTeam } = workspace;
  return (
    <div className="space-y-3">
      {workspace.teams.length > 1 && (
        <select
          aria-label="Workspace"
          className="w-full rounded-md border border-zinc-300 bg-white text-sm"
          value={currentTeam.id}
          disabled={busy}
          onChange={(event) => {
            const selected = workspace.teams.find(
              (team) => team.id === event.target.value,
            );
            if (selected) setCurrentTeam(selected);
          }}
        >
          {workspace.teams.map((team) => (
            <option key={team.id} value={team.id}>
              {team.name}
            </option>
          ))}
        </select>
      )}
      <Button
        onClick={share}
        loading={busy}
        className="w-full bg-zinc-950 text-white hover:bg-zinc-800"
      >
        {!busy && <Link2 />} {busy ? "Creating link…" : "Create trackable link"}
      </Button>
      <p className="break-words text-xs leading-5 text-zinc-600">
        Uploads the original PDF to <strong>{currentTeam.name}</strong>. The
        review stays private.
      </p>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          We couldn’t confirm link creation. Check your{" "}
          <Link href="/documents" target="_blank" className="underline">
            documents
          </Link>{" "}
          before retrying.
        </p>
      )}
    </div>
  );
}
