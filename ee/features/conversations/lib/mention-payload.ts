import { z } from "zod";

const id = z.string().min(1).max(128);
export const mentionPayload = z.object({
  messageId: id,
  conversationId: id,
  dataroomId: id,
  teamId: id,
  recipientUserId: id,
});
export type MentionPayload = z.infer<typeof mentionPayload>;
