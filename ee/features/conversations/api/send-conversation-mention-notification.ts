import type { NextApiRequest, NextApiResponse } from "next";

import { timingSafeEqual } from "node:crypto";

import prisma from "@/lib/prisma";
import { sendEmail } from "@/lib/resend";

import ConversationTeamNotification from "../emails/components/conversation-team-notification";
import { mentionPayload } from "../lib/mention-payload";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).end();
  }
  const secret = process.env.INTERNAL_API_KEY;
  const auth = Buffer.from(req.headers.authorization ?? "", "utf8");
  const expected = Buffer.from(`Bearer ${secret ?? ""}`, "utf8");
  if (
    !secret ||
    auth.length !== expected.length ||
    !timingSafeEqual(auth, expected)
  ) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const parsed = mentionPayload.safeParse(req.body);
  if (!parsed.success)
    return res.status(400).json({ error: "Invalid mention notification." });
  const { messageId, conversationId, dataroomId, teamId, recipientUserId } =
    parsed.data;

  const [message, recipient] = await Promise.all([
    prisma.message.findFirst({
      where: {
        id: messageId,
        conversationId,
        userId: { not: null },
        conversation: { dataroomId, teamId },
      },
      select: {
        content: true,
        userId: true,
        user: { select: { email: true } },
        conversation: {
          select: { title: true, dataroom: { select: { name: true } } },
        },
      },
    }),
    prisma.userTeam.findFirst({
      where: {
        teamId,
        userId: recipientUserId,
        status: "ACTIVE",
        blockedAt: null,
        role: { in: ["ADMIN", "MANAGER"] },
      },
      select: {
        user: { select: { email: true } },
        notificationPreferences: true,
      },
    }),
  ]);
  // Parse a structured mention only. A caller-supplied address cannot direct delivery.
  const preferences = recipient?.notificationPreferences;
  if (
    !message?.content.includes(`@[${recipientUserId}]`) ||
    message.userId === recipientUserId ||
    !recipient?.user.email ||
    (preferences &&
      typeof preferences === "object" &&
      "conversations" in preferences &&
      preferences.conversations === false)
  ) {
    return res
      .status(404)
      .json({ error: "Eligible conversation mention not found." });
  }
  const base = process.env.NEXT_PUBLIC_BASE_URL;
  if (!base)
    return res
      .status(503)
      .json({ error: "Notification service is unavailable." });
  const path = `/datarooms/${encodeURIComponent(dataroomId)}/conversations/${encodeURIComponent(conversationId)}`;
  try {
    await sendEmail({
      to: recipient.user.email,
      subject: "You were mentioned in a data room conversation",
      system: true,
      test: process.env.NODE_ENV === "development",
      idempotencyKey: `conversation-mention/${messageId}/${recipientUserId}`,
      react: ConversationTeamNotification({
        senderEmail: message.user?.email ?? "A team member",
        conversationTitle: message.conversation.title ?? "Conversation",
        dataroomName: message.conversation.dataroom.name,
        url: new URL(path, base).toString(),
      }),
    });
    return res.status(204).end();
  } catch {
    return res
      .status(503)
      .json({ error: "Could not deliver the mention notification." });
  }
}
