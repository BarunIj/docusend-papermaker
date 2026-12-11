import type { NextApiRequest, NextApiResponse } from "next";

import { isViewerAssigned } from "@/ee/features/request-lists/lib/assignments";
import { getClientUploadRequestId } from "@/ee/features/request-lists/lib/client-upload-link";
import {
  assignmentFields,
  resolveRequestListViewer,
  viewerTaskScope,
} from "@/ee/features/request-lists/lib/viewer-access";
import { z } from "zod";

import { verifyDataroomSessionInPagesRouter } from "@/lib/auth/dataroom-auth";
import prisma from "@/lib/prisma";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).end();
  }
  const { linkId, dataroomId } = req.query;
  if (typeof linkId !== "string" || typeof dataroomId !== "string")
    return res.status(400).json({ error: "Missing request list context." });

  try {
    const session = await verifyDataroomSessionInPagesRouter(
      req,
      linkId,
      dataroomId,
    );
    const viewer = await resolveRequestListViewer(session);
    if (!viewer)
      return res.status(404).json({ error: "Request list not available." });
    const scope = viewerTaskScope(viewer);
    if (req.method === "GET") {
      const taskId = getClientUploadRequestId(req.query.taskId);
      if (req.query.taskId !== undefined && !taskId)
        return res.status(400).json({ error: "Invalid request." });
      const tasks = await prisma.task.findMany({
        where: {
          ...scope,
          ...(taskId ? { id: taskId, type: "UPLOAD" } : {}),
        },
        orderBy: [{ orderIndex: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        take: taskId ? 1 : 500,
        select: {
          id: true,
          title: true,
          description: true,
          type: true,
          status: true,
          dueDate: true,
          assignments: { select: assignmentFields },
        },
      });
      const visible = tasks
        .filter((task) => isViewerAssigned(task.assignments, viewer))
        .map(({ assignments: _, ...task }) => task);
      return res
        .status(200)
        .json({ tasks: visible, frozen: viewer.roomFrozen });
    }
    if (
      req.headers["sec-fetch-site"] === "cross-site" ||
      !req.headers["content-type"]?.startsWith("application/json") ||
      viewer.roomFrozen
    )
      return res.status(403).json({ error: "Request list is read only." });
    const body = z
      .object({ taskId: z.string().min(1).max(128) })
      .safeParse(req.body);
    if (!body.success)
      return res.status(400).json({ error: "Invalid request." });

    const updated = await prisma.$transaction(
      async (tx) => {
        const task = await tx.task.findFirst({
          where: {
            ...scope,
            id: body.data.taskId,
            type: { in: ["TODO", "ACKNOWLEDGE"] },
            status: { in: ["OPEN", "IN_PROGRESS"] },
          },
          select: {
            id: true,
            status: true,
            assignments: { select: assignmentFields },
          },
        });
        if (!task || !isViewerAssigned(task.assignments, viewer)) return false;
        const changed = await tx.task.updateMany({
          where: { ...scope, id: task.id, status: task.status },
          data: { status: "SUBMITTED" },
        });
        if (changed.count !== 1) return false;
        await tx.taskActivity.create({
          data: {
            taskId: task.id,
            viewerId: viewer.viewerId,
            viewId: viewer.viewId,
            type: "STATUS_CHANGED",
            fromStatus: task.status,
            toStatus: "SUBMITTED",
          },
        });
        return true;
      },
      { isolationLevel: "Serializable" },
    );
    return updated
      ? res.status(200).json({ id: body.data.taskId })
      : res.status(404).json({ error: "Request not available." });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "P2034"
    )
      return res
        .status(409)
        .json({ error: "The list changed. Refresh and try again." });
    return res
      .status(500)
      .json({ error: "Could not load or update the request list." });
  }
}
