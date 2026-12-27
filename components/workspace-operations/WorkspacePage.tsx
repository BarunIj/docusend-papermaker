import Link from "next/link";
import { redirect } from "next/navigation";

import type { ReactNode } from "react";

import { getServerSession } from "next-auth";

import type { TeamMemberRole } from "@/lib/api/v2/docusend-auth";
import { authOptions } from "@/lib/auth/auth-options";
import prisma from "@/lib/prisma";

export type WorkspaceParams = { searchParams: { team?: string } };

export async function WorkspacePage({
  title,
  path,
  searchParams,
  roles = ["ADMIN"],
  children,
}: WorkspaceParams & {
  title: string;
  path: string;
  roles?: TeamMemberRole[];
  children: (context: {
    teamId: string;
    userId: string;
    role: string;
  }) => ReactNode | Promise<ReactNode>;
}) {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!userId) redirect("/login?next=" + encodeURIComponent(path));
  const memberships = await prisma.userTeam.findMany({
    where: { userId, status: "ACTIVE", blockedAt: null, role: { in: roles } },
    select: { teamId: true, role: true, team: { select: { name: true } } },
    orderBy: [{ team: { name: "asc" } }, { teamId: "asc" }],
  });
  const active =
    searchParams.team === undefined
      ? memberships[0]
      : memberships.find((m) => m.teamId === searchParams.team);
  return (
    <main className="mx-auto max-w-4xl space-y-6 break-words px-4 py-8 text-slate-900">
      <Link className="underline" href="/docusend">
        All workspace tools
      </Link>
      <header className="flex flex-wrap items-end justify-between gap-4 border-b pb-5">
        <h1 className="text-2xl font-semibold">{title}</h1>
        {memberships.length > 0 && (
          <form
            action={path}
            className="flex max-w-full flex-wrap items-end gap-2"
          >
            <label className="grid min-w-0 gap-1 text-sm">
              Workspace
              <select
                name="team"
                className="max-w-full rounded border p-2"
                defaultValue={active?.teamId}
              >
                {memberships.map((m) => (
                  <option key={m.teamId} value={m.teamId}>
                    {m.team.name}
                  </option>
                ))}
              </select>
            </label>
            <button className="rounded border px-3 py-2 text-sm">Switch</button>
          </form>
        )}
      </header>
      {active ? (
        <section key={active.teamId}>
          {await children({ teamId: active.teamId, role: active.role, userId })}
        </section>
      ) : (
        <p role="alert">
          This workspace is unavailable. Ask an administrator for access.
        </p>
      )}
    </main>
  );
}
