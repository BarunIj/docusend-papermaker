import type { Prisma } from "@prisma/client";

import prisma from "@/lib/prisma";
import { checkLinkClickwrapAccess } from "@/lib/signing/clickwrap-access";
import { isEmailMatched, mergeGroupDomains } from "@/lib/utils/email-domain";
import { checkViewerEmailAccess } from "@/lib/utils/global-block-list";

type VerifiedView = {
  isArchived: boolean;
  verified: boolean;
  linkId: string;
  viewerId: string | null;
  dataroomId: string | null;
  teamId: string | null;
  groupId: string | null;
};

export function isDiligenceBidderView(
  view: VerifiedView | null,
  scope: {
    linkId: string;
    viewerId: string;
    dataroomId: string;
    teamId: string;
    groupId: string | null;
  },
): boolean {
  return (
    !!view?.verified &&
    !view.isArchived &&
    view.linkId === scope.linkId &&
    view.viewerId === scope.viewerId &&
    view.dataroomId === scope.dataroomId &&
    view.teamId === scope.teamId &&
    view.groupId === scope.groupId
  );
}

const bidderViewFields = {
  id: true,
  dataroomViewId: true,
  isArchived: true,
  verified: true,
  linkId: true,
  viewerId: true,
  dataroomId: true,
  teamId: true,
  groupId: true,
} satisfies Prisma.ViewSelect;

export async function getDiligenceContext({
  teamId,
  dataroomId,
  conversationId,
}: {
  teamId: string;
  dataroomId: string;
  conversationId: string;
}) {
  const thread = await prisma.conversation.findFirst({
    where: {
      id: conversationId,
      teamId,
      dataroomId,
      visibilityMode: "PRIVATE",
      origin: "visitor",
      isEnabled: true,
      dataroom: { teamId, conversationsEnabled: true, isFrozen: false },
    },
    select: {
      linkId: true,
      viewerGroupId: true,
      initialView: { select: bidderViewFields },
      dataroomDocumentId: true,
      documentPageNumber: true,
      documentVersionNumber: true,
      participants: {
        where: { viewerId: { not: null } },
        select: { viewerId: true, role: true },
        take: 2,
      },
      messages: {
        where: { viewerId: { not: null }, isInternalNote: false },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        select: {
          id: true,
          content: true,
          view: { select: bidderViewFields },
          viewer: { select: { id: true, email: true, teamId: true } },
        },
      },
    },
  });

  const question = thread?.messages[0];
  const bidder = question?.viewer;
  if (
    !thread?.linkId ||
    !question ||
    !bidder ||
    bidder.teamId !== teamId ||
    thread.participants.length !== 1 ||
    thread.participants[0].role !== "OWNER" ||
    thread.participants[0].viewerId !== bidder.id
  ) {
    return null;
  }

  const link = await prisma.link.findFirst({
    where: {
      id: thread.linkId,
      teamId,
      dataroomId,
      linkType: "DATAROOM_LINK",
      deletedAt: null,
      isArchived: false,
      enableConversation: true,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    select: {
      id: true,
      domainId: true,
      domainSlug: true,
      slug: true,
      allowList: true,
      denyList: true,
      audienceType: true,
      enableAIAgents: true,
      enableAgreement: true,
      isFileRequestOnly: true,
      group: {
        select: {
          id: true,
          teamId: true,
          dataroomId: true,
          allowAll: true,
          domains: true,
          members: { where: { viewerId: bidder.id }, select: { id: true } },
        },
      },
      permissionGroup: {
        select: { id: true, teamId: true, dataroomId: true },
      },
      team: { select: { globalBlockList: true, agentsEnabled: true } },
      dataroom: { select: { agentsEnabled: true } },
      visitorGroups: {
        where: { visitorGroup: { teamId } },
        select: { visitorGroup: { select: { emails: true } } },
      },
    },
  });
  if (!link || link.isFileRequestOnly) return null;

  const { group, permissionGroup } = link;
  const accessGroup = group ?? permissionGroup;
  if (
    accessGroup &&
    (accessGroup.teamId !== teamId || accessGroup.dataroomId !== dataroomId)
  ) {
    return null;
  }

  const bidderGroup = link.audienceType === "GROUP" ? group : null;
  if (link.audienceType === "GROUP" && !bidderGroup) return null;
  const verifiedScope = {
    teamId,
    dataroomId,
    linkId: link.id,
    viewerId: bidder.id,
    groupId: bidderGroup?.id ?? null,
  };
  if (
    !isDiligenceBidderView(thread.initialView, verifiedScope) ||
    !isDiligenceBidderView(question.view, verifiedScope) ||
    (thread.viewerGroupId && thread.viewerGroupId !== verifiedScope.groupId)
  ) {
    return null;
  }

  // A document question can point at a child visit. Its room visit holds
  // the receipt and must still authorize the bidder when a draft is made.
  if (link.enableAgreement) {
    const visit = question.view;
    if (
      !visit ||
      !(await checkLinkClickwrapAccess(
        link.id,
        visit.dataroomViewId ?? visit.id,
      ))
    )
      return null;
  }

  const groupAllowList =
    bidderGroup && !bidderGroup.allowAll
      ? [
          ...mergeGroupDomains([], bidderGroup.domains),
          ...(bidderGroup.members.length ? [bidder.email] : []),
        ]
      : [];
  if (
    (bidderGroup &&
      !bidderGroup.allowAll &&
      !groupAllowList.some((entry) => isEmailMatched(bidder.email, entry))) ||
    checkViewerEmailAccess({
      email: bidder.email,
      allowList: [
        ...link.allowList,
        ...link.visitorGroups.flatMap(
          ({ visitorGroup }) => visitorGroup.emails,
        ),
        ...groupAllowList,
      ],
      denyList: link.denyList,
      globalBlockList: link.team?.globalBlockList,
    }).denied
  ) {
    return null;
  }

  return {
    teamId,
    dataroomId,
    link,
    questionId: question.id,
    question: question.content,
    preferredDocumentId: thread.dataroomDocumentId,
    preferredPage: thread.documentPageNumber,
    preferredVersion: thread.documentVersionNumber,
  };
}

export type DiligenceContext = NonNullable<
  Awaited<ReturnType<typeof getDiligenceContext>>
>;

export function diligenceReadableFolders(
  folders: { id: string; parentId: string | null }[],
  visible: Set<string>,
): string[] {
  const parents = new Map(
    folders.map((folder) => [folder.id, folder.parentId]),
  );
  return folders.flatMap(({ id }) => {
    let folder: string | null = id;
    const visited = new Set<string>();
    while (folder !== null) {
      if (!parents.has(folder) || !visible.has(folder) || visited.has(folder)) {
        return [];
      }
      visited.add(folder);
      folder = parents.get(folder) ?? null;
    }
    return [id];
  });
}

export async function diligenceDocumentScope({
  teamId,
  dataroomId,
  link,
}: {
  dataroomId: string;
  teamId: string;
  link: {
    group: { id: string } | null;
    permissionGroup: { id: string } | null;
  };
}): Promise<Prisma.DataroomDocumentWhereInput> {
  const scope = {
    dataroomId,
    document: { teamId, downloadOnly: false, isExternalUpload: false },
  };

  const select = { itemId: true, itemType: true } as const;
  const controls = link.group
    ? prisma.viewerGroupAccessControls.findMany({
        where: { groupId: link.group.id, canView: true },
        select,
      })
    : link.permissionGroup
      ? prisma.permissionGroupAccessControls.findMany({
          where: { groupId: link.permissionGroup.id, canView: true },
          select,
        })
      : null;
  if (!controls) return scope;

  const [permissions, folders] = await Promise.all([
    controls,
    prisma.dataroomFolder.findMany({
      where: { dataroomId },
      select: { id: true, parentId: true },
    }),
  ]);

  const visible = new Set<string>();
  const documentIds: string[] = [];
  for (const { itemId, itemType } of permissions) {
    if (itemType === "DATAROOM_FOLDER") visible.add(itemId);
    if (itemType === "DATAROOM_DOCUMENT") documentIds.push(itemId);
  }

  return {
    ...scope,
    id: { in: documentIds },
    OR: [
      { folderId: null },
      { folderId: { in: diligenceReadableFolders(folders, visible) } },
    ],
  };
}
