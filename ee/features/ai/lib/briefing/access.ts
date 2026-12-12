import type { DataroomSession } from "@/lib/auth/dataroom-auth";
import { getFeatureFlags } from "@/lib/featureFlags";
import prisma from "@/lib/prisma";
import {
  extractEmailDomain,
  normalizeGroupDomain,
} from "@/lib/utils/email-domain";
import { checkViewerEmailAccess } from "@/lib/utils/global-block-list";

// Only a real room visit can grant access. Do not infer the viewer, team, or
// permitted files from a chat ID, a preview, or a list supplied by the browser.
export async function getBriefingScope(session: DataroomSession) {
  const { viewId, viewerId, linkId, dataroomId } = session;
  const view = await prisma.view.findFirst({
    where: {
      id: viewId,
      viewType: "DATAROOM_VIEW",
      viewerId: viewerId ?? null,
      linkId,
      dataroomId,
      isArchived: false,
    },
    select: {
      viewerEmail: true,
      link: {
        select: {
          linkType: true,
          dataroomId: true,
          teamId: true,
          isArchived: true,
          deletedAt: true,
          expiresAt: true,
          isFileRequestOnly: true,
          enableAIAgents: true,
          emailProtected: true,
          emailAuthenticated: true,
          allowList: true,
          denyList: true,
          audienceType: true,
          groupId: true,
          permissionGroupId: true,
          group: {
            select: {
              allowAll: true,
              domains: true,
              members: { select: { viewer: { select: { email: true } } } },
            },
          },
          visitorGroups: {
            select: { visitorGroup: { select: { emails: true } } },
          },
          team: {
            select: {
              agentsEnabled: true,
              pauseStartsAt: true,
              globalBlockList: true,
            },
          },
          dataroom: {
            select: {
              teamId: true,
              isFrozen: true,
              agentsEnabled: true,
              vectorStoreId: true,
            },
          },
        },
      },
    },
  });
  if (!view) return null;
  const { link, viewerEmail } = view;
  const { teamId, team, dataroom } = link;
  const now = Date.now();
  if (
    session.expiresAt <= now ||
    link.linkType !== "DATAROOM_LINK" ||
    link.dataroomId !== dataroomId ||
    !teamId ||
    dataroom?.teamId !== teamId ||
    link.isArchived ||
    link.deletedAt ||
    link.isFileRequestOnly ||
    (link.expiresAt && link.expiresAt.getTime() <= now) ||
    (team?.pauseStartsAt && team.pauseStartsAt.getTime() <= now) ||
    dataroom.isFrozen ||
    !team?.agentsEnabled ||
    !dataroom.agentsEnabled ||
    !link.enableAIAgents ||
    (link.emailProtected && !viewerEmail) ||
    (link.emailAuthenticated && !session.verified) ||
    !(await getFeatureFlags({ teamId })).ai
  )
    return null;

  const group = link.audienceType === "GROUP" ? link.group : null;
  if (link.audienceType === "GROUP" && (!group || !link.groupId)) return null;
  const groupEntries: string[] = [];
  if (group && !group.allowAll) {
    const emails = group.members.map(({ viewer }) => viewer.email);
    const domain = extractEmailDomain(viewerEmail ?? "");
    if (
      !viewerEmail ||
      (!emails.includes(viewerEmail) &&
        !(
          domain &&
          group.domains.some((entry) => normalizeGroupDomain(entry) === domain)
        ))
    )
      return null;
    groupEntries.push(...emails, ...group.domains);
  }
  if (
    checkViewerEmailAccess({
      email: viewerEmail ?? undefined,
      allowList: [
        ...link.allowList,
        ...link.visitorGroups.flatMap(
          ({ visitorGroup }) => visitorGroup.emails,
        ),
        ...groupEntries,
      ],
      denyList: link.denyList,
      globalBlockList: team.globalBlockList,
    }).denied
  )
    return null;

  // Mirror the actual document-open check in views-dataroom. Folder
  // visibility alone doesn't grant access to a citation's destination.
  const groupId = link.groupId || link.permissionGroupId;
  let allowedIds: string[] | undefined;
  if (groupId) {
    const query = {
      where: {
        groupId,
        itemType: "DATAROOM_DOCUMENT" as const,
        OR: [{ canView: true }, { canDownload: true }],
      },
      select: { itemId: true },
    };
    const controls = link.groupId
      ? await prisma.viewerGroupAccessControls.findMany(query)
      : await prisma.permissionGroupAccessControls.findMany(query);
    allowedIds = controls.map(({ itemId }) => itemId);
  }
  const documents = await prisma.dataroomDocument.findMany({
    where: {
      dataroomId,
      ...(allowedIds && { id: { in: allowedIds } }),
      document: { teamId, isExternalUpload: false, downloadOnly: false },
    },
    orderBy: { id: "asc" },
    select: {
      id: true,
      document: {
        select: {
          id: true,
          name: true,
          versions: {
            where: { isPrimary: true },
            select: {
              id: true,
              fileId: true,
              contentType: true,
              file: true,
              storageType: true,
              fileSize: true,
            },
          },
        },
      },
    },
  });
  return {
    teamId,
    dataroomId,
    vectorStoreId: dataroom.vectorStoreId,
    documents,
  };
}

export type BriefingScope = NonNullable<
  Awaited<ReturnType<typeof getBriefingScope>>
>;
