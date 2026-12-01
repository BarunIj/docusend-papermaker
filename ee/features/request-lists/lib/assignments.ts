export type TaskAssignmentTarget = {
  email: string | null;
  viewerId: string | null;
  groupId: string | null;
  linkId: string | null;
};

export type AssignedViewer = {
  email: string | null;
  viewerId: string;
  linkId: string;
  groupIds: ReadonlySet<string>;
};

export function normalizeAssignmentEmail(email: string) {
  return email.trim().toLowerCase();
}

/** A task with no valid explicit assignee is never shown to a visitor. */
export function isViewerAssigned(
  assignments: readonly TaskAssignmentTarget[],
  viewer: AssignedViewer,
) {
  return assignments.some((assignment) => {
    const { email, viewerId, groupId, linkId } = assignment;
    if ([email, viewerId, groupId, linkId].filter(Boolean).length !== 1)
      return false;
    if (viewerId) return viewerId === viewer.viewerId;
    if (groupId) return viewer.groupIds.has(groupId);
    if (linkId) return linkId === viewer.linkId;
    return !!(
      email &&
      viewer.email &&
      normalizeAssignmentEmail(email) === normalizeAssignmentEmail(viewer.email)
    );
  });
}
