import type { Prisma } from "@prisma/client";

import type { DataroomSession } from "@/lib/auth/dataroom-auth";
import { resolveRequestListEnabled } from "@/lib/featureFlags/request-list";
import prisma from "@/lib/prisma";

import { type AssignedViewer, isViewerAssigned } from "./assignments";

export const assignmentFields = {
  email: true,
  groupId: true,
  linkId: true,
  viewerId: true,
} satisfies Prisma.TaskAssignmentSelect;

export type RequestListViewer = AssignedViewer & {
  teamId: string;
  dataroomId: string;
  viewId: string;
  roomFrozen: boolean;
};

export async function resolveRequestListViewer(
  session: DataroomSession | null,
): Promise<RequestListViewer | null> {
  if (!session?.verified || !session.viewerId) return null;
  const link = await prisma.link.findFirst({
    where: {
      id: session.linkId,
      dataroomId: session.dataroomId,
      isArchived: false,
      deletedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    select: {
      teamId: true,
      team: { select: { plan: true } },
      dataroom: {
        select: { teamId: true, requestListEnabled: true, isFrozen: true },
      },
    },
  });
  if (
    !link?.teamId ||
    !link.dataroom?.requestListEnabled ||
    link.dataroom.teamId !== link.teamId
  )
    return null;
  const viewer = await prisma.viewer.findFirst({
    where: {
      id: session.viewerId,
      teamId: link.teamId,
      views: {
        some: {
          id: session.viewId,
          linkId: session.linkId,
          dataroomId: session.dataroomId,
          verified: true,
        },
      },
    },
    select: {
      email: true,
      groups: {
        where: {
          group: { teamId: link.teamId, dataroomId: session.dataroomId },
        },
        select: { groupId: true },
      },
    },
  });
  if (
    !viewer ||
    !(await resolveRequestListEnabled({
      teamId: link.teamId,
      teamPlan: link.team?.plan,
    }))
  )
    return null;
  return {
    email: viewer.email,
    viewerId: session.viewerId,
    linkId: session.linkId,
    groupIds: new Set(viewer.groups.map((group) => group.groupId)),
    teamId: link.teamId,
    dataroomId: session.dataroomId,
    viewId: session.viewId,
    roomFrozen: link.dataroom.isFrozen,
  };
}

export function viewerTaskScope(
  viewer: RequestListViewer,
): Prisma.TaskWhereInput {
  const { dataroomId, teamId, viewerId, email, linkId, groupIds } = viewer;
  return {
    dataroomId,
    teamId,
    taskList: { dataroomId, teamId },
    assignments: {
      some: {
        OR: [
          { viewerId },
          { linkId },
          { groupId: { in: [...groupIds] } },
          ...(email
            ? [
                {
                  email: { equals: email.trim(), mode: "insensitive" as const },
                },
              ]
            : []),
        ],
      },
    },
  };
}

export async function getAssignedUploadTask(
  viewer: RequestListViewer,
  taskId: string,
) {
  if (viewer.roomFrozen) return null;
  const task = await prisma.task.findFirst({
    where: {
      ...viewerTaskScope(viewer),
      id: taskId,
      type: "UPLOAD",
      status: { in: ["OPEN", "IN_PROGRESS"] },
    },
    select: {
      id: true,
      status: true,
      uploadFolderId: true,
      assignments: { select: assignmentFields },
    },
  });
  return task && isViewerAssigned(task.assignments, viewer) ? task : null;
}
