import { normalizeAssignmentEmail } from "@/ee/features/request-lists/lib/assignments";
import { z } from "zod";

import { withTeamApi } from "@/lib/api/auth/with-session-team";
import { resolveRequestListEnabled } from "@/lib/featureFlags/request-list";
import prisma from "@/lib/prisma";
import { constructLinkUrl } from "@/lib/utils/link-url";

const createTask = z.object({
  action: z.literal("create"),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  category: z.enum(["KYC", "Tax", "Onboarding", ""]).optional(),
  email: z.string().trim().email().max(254),
  type: z.enum(["TODO", "ACKNOWLEDGE", "UPLOAD"]),
});
const changeStatus = z.object({
  action: z.literal("status"),
  id: z.string().min(1).max(128),
  status: z.enum(["OPEN", "IN_PROGRESS", "SUBMITTED", "COMPLETED"]),
});
const mutation = z.discriminatedUnion("action", [createTask, changeStatus]);

export default withTeamApi(
  async ({ req, res, teamId, userId, permissions, team }) => {
    res.setHeader("Cache-Control", "private, no-store");
    const dataroomId = req.query.id;
    if (typeof dataroomId !== "string")
      return res.status(400).json({ error: "Missing data room." });
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).end();
    }

    const room = await prisma.dataroom.findFirst({
      where: { id: dataroomId, teamId },
      select: { isFrozen: true, requestListEnabled: true },
    });
    if (
      !room ||
      !(await resolveRequestListEnabled({ teamId, teamPlan: team.plan }))
    ) {
      return res.status(404).json({ error: "Request list not available." });
    }

    if (req.method === "GET") {
      const tasks = await prisma.task.findMany({
        where: { dataroomId, teamId, taskList: { dataroomId, teamId } },
        orderBy: [{ orderIndex: "asc" }, { createdAt: "desc" }, { id: "asc" }],
        take: 500,
        select: {
          id: true,
          title: true,
          description: true,
          category: true,
          type: true,
          status: true,
          dueDate: true,
          assignments: {
            select: {
              email: true,
              viewer: { select: { email: true } },
              group: { select: { name: true } },
              link: { select: { name: true } },
            },
          },
          _count: { select: { uploads: true } },
        },
      });
      const clientLinks = room.requestListEnabled
        ? await prisma.link.findMany({
            where: {
              teamId,
              dataroomId,
              linkType: "DATAROOM_LINK",
              emailAuthenticated: true,
              deletedAt: null,
              isArchived: false,
              OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
            },
            orderBy: { createdAt: "desc" },
            take: 100,
            select: {
              id: true,
              name: true,
              domainId: true,
              domainSlug: true,
              slug: true,
            },
          })
        : [];

      return res.json({
        tasks,
        frozen: room.isFrozen,
        enabled: room.requestListEnabled,
        clientLinks: clientLinks.map((link) => ({
          id: link.id,
          name: link.name,
          url: constructLinkUrl(link),
        })),
      });
    }

    if (!permissions.has("datarooms.write") || room.isFrozen)
      return res.status(403).json({ error: "This request list is read only." });
    if (
      req.headers["sec-fetch-site"] === "cross-site" ||
      !req.headers["content-type"]?.startsWith("application/json")
    )
      return res.status(403).json({ error: "Unsupported request." });
    const parsed = mutation.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ error: "Check the request details." });
    const action = parsed.data;
    try {
      if (action.action === "create") {
        const task = await prisma.$transaction(
          async (tx) => {
            const list =
              (await tx.taskList.findFirst({
                where: { dataroomId, teamId },
                orderBy: [
                  { orderIndex: "asc" },
                  { createdAt: "asc" },
                  { id: "asc" },
                ],
              })) ??
              (await tx.taskList.create({
                data: {
                  dataroomId,
                  teamId,
                  name: "Request list",
                  orderIndex: 0,
                },
              }));
            return tx.task.create({
              data: {
                dataroomId,
                teamId,
                taskListId: list.id,
                title: action.title,
                description: action.description,
                category: action.category || null,
                type: action.type,
                createdByUserId: userId,
                assignments: {
                  create: { email: normalizeAssignmentEmail(action.email) },
                },
                activities: { create: { type: "CREATED", userId } },
              },
              select: { id: true },
            });
          },
          { isolationLevel: "Serializable" },
        );
        return res.status(201).json(task);
      }

      const changed = await prisma.$transaction(async (tx) => {
        const task = await tx.task.findFirst({
          where: {
            id: action.id,
            teamId,
            dataroomId,
            taskList: { dataroomId, teamId },
          },
          select: { id: true, status: true },
        });
        if (!task) return false;
        if (task.status === action.status) return true;
        const updated = await tx.task.updateMany({
          where: { id: task.id, teamId, dataroomId, status: task.status },
          data: { status: action.status },
        });
        if (updated.count !== 1) return false;
        await tx.taskActivity.create({
          data: {
            taskId: task.id,
            type: "STATUS_CHANGED",
            fromStatus: task.status,
            toStatus: action.status,
            userId,
          },
        });
        return true;
      });
      return changed
        ? res.status(200).json({ id: action.id })
        : res.status(404).json({ error: "Request not found or changed." });
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "P2034"
      )
        return res.status(409).json({ error: "The list changed. Try again." });
      return res.status(500).json({ error: "Could not save the request." });
    }
  },
  { requiredPermissions: ["datarooms.read"], dataroomParam: "id" },
);
