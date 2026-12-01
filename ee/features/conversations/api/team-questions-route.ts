import { z } from "zod";

import { withTeamApi } from "@/lib/api/auth/with-session-team";
import { MAX_MESSAGE_LENGTH } from "@/lib/constants";
import prisma from "@/lib/prisma";
import { sanitizePlainText } from "@/lib/utils/sanitize-html";

const id = z.string().min(1).max(128);
const questionInput = z
  .object({
    content: z
      .string()
      .max(MAX_MESSAGE_LENGTH)
      .transform(sanitizePlainText)
      .pipe(z.string().min(1)),
    category: z.string().trim().max(120).nullable().optional(),
    priority: z.enum(["high", "medium", "low", "none"]).nullable().optional(),
    dataroomDocumentId: id.nullable().optional(),
    documentPageNumber: z
      .number()
      .int()
      .positive()
      .max(100000)
      .nullable()
      .optional(),
    viewerId: id.optional(),
  })
  .strict();

const updateInput = questionInput
  .omit({ viewerId: true })
  .partial()
  .extend({
    status: z.enum(["unanswered", "answered", "closed"]).optional(),
  });

const details = {
  assignments: {
    select: {
      id: true,
      viewerId: true,
      linkId: true,
      groupId: true,
      email: true,
    },
  },
  conversations: {
    select: { id: true, recipientViewerId: true, updatedAt: true },
  },
} as const;

export const handleRoute = withTeamApi(
  async ({ req, res, userId, teamId, permissions }) => {
    res.setHeader("Cache-Control", "private, no-store");
    const parsedRoom = id.safeParse(req.query.id);
    const parts = req.query.questions ?? [];
    if (
      !parsedRoom.success ||
      !Array.isArray(parts) ||
      parts.length > 1 ||
      (parts[0] && !id.safeParse(parts[0]).success)
    ) {
      return res
        .status(400)
        .json({ error: "Invalid data room or question path." });
    }

    const dataroomId = parsedRoom.data;
    const questionId = parts[0];
    const scope = { dataroomId, teamId };
    const room = await prisma.dataroom.findFirst({
      where: { id: dataroomId, teamId },
      select: { id: true, conversationsEnabled: true, isFrozen: true },
    });
    if (!room) return res.status(404).json({ error: "Data room not found." });

    if (req.method === "GET") {
      if (questionId) {
        const question = await prisma.dataroomQuestion.findFirst({
          where: { id: questionId, ...scope },
          include: details,
        });
        return question
          ? res.json(question)
          : res.status(404).json({ error: "Question not found." });
      }
      const questions = await prisma.dataroomQuestion.findMany({
        where: scope,
        include: details,
        orderBy: [{ orderIndex: "asc" }, { createdAt: "desc" }],
        take: 200,
      });
      return res.json(questions);
    }

    if (!permissions.has("datarooms.write") || room.isFrozen) {
      return res
        .status(403)
        .json({ error: "Data room write access is required." });
    }
    if (req.method === "DELETE" && questionId) {
      const deleted = await prisma.dataroomQuestion.deleteMany({
        where: { id: questionId, ...scope },
      });
      return deleted.count
        ? res.status(204).end()
        : res.status(404).json({ error: "Question not found." });
    }
    if (
      !(
        (req.method === "POST" && !questionId) ||
        (req.method === "PATCH" && questionId)
      )
    ) {
      res.setHeader("Allow", questionId ? "GET, PATCH, DELETE" : "GET, POST");
      return res.status(405).end();
    }
    if (!req.headers["content-type"]?.startsWith("application/json")) {
      return res.status(415).json({ error: "Expected a JSON request." });
    }
    const parsed = (questionId ? updateInput : questionInput).safeParse(
      req.body,
    );
    if (!parsed.success)
      return res.status(400).json({ error: "Invalid question data." });
    const data = parsed.data;
    if (
      data.dataroomDocumentId &&
      !(await prisma.dataroomDocument.findFirst({
        where: {
          id: data.dataroomDocumentId,
          dataroomId,
          document: { teamId },
        },
        select: { id: true },
      }))
    )
      return res
        .status(400)
        .json({ error: "Document is not part of this data room." });

    if (questionId) {
      const updated = await prisma.dataroomQuestion.updateMany({
        where: { id: questionId, ...scope },
        data,
      });
      return updated.count
        ? res.json({ id: questionId })
        : res.status(404).json({ error: "Question not found." });
    }

    const { viewerId, ...fields } = questionInput.parse(req.body);
    let roomViewer: { id: string } | null = null;
    if (viewerId) {
      if (!room.conversationsEnabled)
        return res
          .status(403)
          .json({ error: "Conversations are disabled for this room." });
      roomViewer = await prisma.viewer.findFirst({
        where: {
          id: viewerId,
          teamId,
          verified: true,
          OR: [
            { dataroomId },
            { views: { some: { dataroomId, verified: true } } },
          ],
        },
        select: { id: true },
      });
      if (!roomViewer)
        return res
          .status(400)
          .json({ error: "Choose a verified viewer of this data room." });
    }

    const created = await prisma.dataroomQuestion.create({
      data: {
        ...fields,
        ...scope,
        createdByUserId: userId,
        ...(roomViewer && {
          assignments: { create: { viewerId: roomViewer.id } },
          conversations: {
            create: {
              ...scope,
              origin: "admin",
              title: fields.content.slice(0, 150),
              dataroomDocumentId: fields.dataroomDocumentId,
              documentPageNumber: fields.documentPageNumber,
              recipientViewerId: roomViewer.id,
              participants: { create: { viewerId: roomViewer.id } },
              messages: { create: { content: fields.content, userId } },
            },
          },
        }),
      },
      include: details,
    });
    return res.status(201).json(created);
  },
  { requiredPermissions: ["datarooms.read"], dataroomParam: "id" },
);
