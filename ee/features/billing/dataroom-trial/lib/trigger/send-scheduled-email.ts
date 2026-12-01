import { task } from "@trigger.dev/sdk";
import { z } from "zod";

import { sendDataroomInfoEmail } from "@/lib/emails/send-dataroom-info";
import prisma from "@/lib/prisma";
import { sendEmail } from "@/lib/resend";

import DataroomTrial24hReminderEmail from "@/components/emails/dataroom-trial-24h";
import DataroomTrialEnd from "@/components/emails/dataroom-trial-end";

const HOUR_MS = 60 * 60 * 1000;
const scheduledRecipient = z.object({
  to: z.string().email(),
  name: z.string().trim().max(200),
  teamId: z.string().min(1),
});

type TrialRecipient = z.infer<typeof scheduledRecipient>;

async function findDeliverableTrial(input: TrialRecipient) {
  const membership = await prisma.userTeam.findFirst({
    where: {
      teamId: input.teamId,
      status: "ACTIVE",
      blockedAt: null,
      role: "ADMIN",
      user: { email: input.to },
      team: { plan: { contains: "drtrial" } },
    },
    select: {
      userId: true,
      team: {
        select: {
          trialStartedAt: true,
          trialEndsAt: true,
          datarooms: {
            orderBy: { createdAt: "asc" },
            take: 1,
            select: { createdAt: true },
          },
        },
      },
    },
  });
  if (!membership) return null;
  const startedAt =
    membership.team.trialStartedAt ?? membership.team.datarooms[0]?.createdAt;
  const endsAt =
    membership.team.trialEndsAt?.getTime() ??
    (startedAt ? startedAt.getTime() + 7 * 24 * HOUR_MS : undefined);
  return endsAt ? { endsAt, userId: membership.userId } : null;
}

export const sendDataroomTrialInfoEmailTask = task({
  id: "send-dataroom-trial-info-email",
  run: async (payload: { to: string; name: string; useCase: string }) => {
    const input = scheduledRecipient
      .omit({ teamId: true })
      .extend({ useCase: z.string().max(200) })
      .parse(payload);
    await sendDataroomInfoEmail(
      { user: { email: input.to, name: input.name } },
      input.useCase,
    );
  },
});

export const sendDataroomTrial24hReminderEmailTask = task({
  id: "send-dataroom-trial-24h-reminder-email",
  run: async (payload: TrialRecipient) => {
    const input = scheduledRecipient.parse(payload);
    const trial = await findDeliverableTrial(input);
    if (!trial) return;
    const remaining = trial.endsAt - Date.now();
    // Accept small scheduling drift but skip superseded or expired reminders.
    if (remaining <= 0 || remaining > 25 * HOUR_MS) return;
    await sendEmail({
      to: input.to,
      subject: "Your Data Room Plus plan trial expires in 24 hours",
      react: DataroomTrial24hReminderEmail({ name: input.name }),
      from: "Marc Seitz <marc@papermark.com>",
      test: process.env.NODE_ENV === "development",
      idempotencyKey: `trial-reminder/${input.teamId}/${trial.userId}/${trial.endsAt}`,
    });
  },
});

export const sendDataroomTrialExpiredEmailTask = task({
  id: "send-dataroom-trial-expired-email",
  run: async (payload: TrialRecipient) => {
    const input = scheduledRecipient.parse(payload);
    const trial = await findDeliverableTrial(input);
    if (!trial || trial.endsAt > Date.now()) return;
    await sendEmail({
      to: input.to,
      subject: "Your Data Room Plus plan trial has ended",
      react: DataroomTrialEnd({ name: input.name }),
      from: "Marc Seitz <marc@papermark.com>",
      test: process.env.NODE_ENV === "development",
      idempotencyKey: `trial-expired/${input.teamId}/${trial.userId}/${trial.endsAt}`,
    });
  },
});
