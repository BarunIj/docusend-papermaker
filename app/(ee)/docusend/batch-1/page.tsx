import { redirect } from "next/navigation";

import { getServerSession } from "next-auth";

import { authOptions } from "@/lib/auth/auth-options";
import prisma from "@/lib/prisma";
import { MAX_FIRST_LINK_FILE_SIZE_BYTES } from "@/lib/usage-metering/plan-limits";

import Workspace from "./workspace";

export default async function DocuSendBatch1Page({
  searchParams,
}: {
  searchParams: { team?: string };
}) {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!userId) redirect("/login?next=/docusend/batch-1");
  const teams = await prisma.team.findMany({
    where: { users: { some: { userId, status: "ACTIVE", blockedAt: null } } },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  const teamId =
    teams.find((team) => team.id === searchParams.team)?.id ?? teams[0]?.id;
  if (!teamId)
    return <main className="p-6">Join a workspace to use these tools.</main>;
  const versions = {
    isPrimary: true,
    fileSize: { gt: 0, lte: MAX_FIRST_LINK_FILE_SIZE_BYTES },
    file: { not: "" },
  };
  const [links, docs] = await Promise.all([
    prisma.link.findMany({
      where: {
        teamId,
        ownerId: userId,
        documentId: { not: null },
        isArchived: false,
        deletedAt: null,
      },
      select: { id: true, name: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.document.findMany({
      where: {
        teamId,
        ownerId: userId,
        hiddenInAllDocuments: false,
        versions: { some: versions },
      },
      select: {
        id: true,
        name: true,
        versions: { where: versions, select: { fileSize: true }, take: 1 },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
  ]);
  const documents = docs.map(({ id, name, versions }) => ({
    id,
    name,
    fileSizeBytes: Number(versions[0].fileSize),
  }));
  return (
    <Workspace
      key={teamId}
      teamId={teamId}
      teams={teams}
      links={links}
      documents={documents}
    />
  );
}
