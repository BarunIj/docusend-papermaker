import { isTeamPaused } from "@/ee/features/billing/cancellation/lib/is-team-paused";
import { createHash } from "node:crypto";

import prisma from "@/lib/prisma";
import { isPublicHostnameLiteral } from "@/lib/utils/ssrf-protection";
import { createWebhookSignature } from "@/lib/webhook/signature";

import { storedDealSettingsSchema } from "./validation";

export function allowedWebhookUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      isPublicHostnameLiteral(url.hostname)
    );
  } catch {
    return false;
  }
}

export function webhookTargetHash(webhook: { id: string; url: string }) {
  return createHash("sha256")
    .update(webhook.id)
    .update("\u0000")
    .update(webhook.url)
    .digest("hex");
}

export async function getIntelligenceWebhooks(teamId: string) {
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: {
      plan: true,
      pausedAt: true,
      pauseStartsAt: true,
      pauseEndsAt: true,
    },
  });
  if (
    !team ||
    team.plan === "free" ||
    team.plan === "pro" ||
    isTeamPaused(team)
  )
    return [];
  const webhooks = await prisma.webhook.findMany({
    where: { teamId },
    orderBy: { name: "asc" },
    take: 100,
    select: { id: true, name: true, url: true },
  });
  return webhooks.filter((webhook) => allowedWebhookUrl(webhook.url));
}

type DeliveryStatus = "submitted" | "unavailable" | "not-authorized" | "failed";

/** This is called once for a durable event claim. Each transport also deduplicates the event ID. */
export async function deliverIntelligenceActions(input: {
  teamId: string;
  eventId: string;
  trigger: string;
  assigneeId: string | null;
  actions: string[];
  occurredAt: Date;
}): Promise<Record<string, DeliveryStatus>> {
  const { teamId, eventId, trigger, occurredAt } = input;
  const row = await prisma.dealIntelligenceSettings.findUnique({
    where: { teamId },
    select: { settings: true },
  });
  const parsed = storedDealSettingsSchema.safeParse(row?.settings);
  const automation = parsed.success ? parsed.data.automation : undefined;
  const authorized = (action: "email_notification" | "authorized_webhook") =>
    automation?.enabled &&
    automation.externalActionsApproved &&
    automation.actions.includes(action) &&
    automation.triggers.some((value) => value === trigger);
  const delivery: Record<string, DeliveryStatus> = {};

  if (input.actions.includes("email_notification")) {
    delivery.email_notification = "not-authorized";
    if (authorized("email_notification") && input.assigneeId) {
      const membership = await prisma.userTeam.findFirst({
        where: {
          teamId,
          userId: input.assigneeId,
          status: "ACTIVE",
          blockedAt: null,
          role: { in: ["ADMIN", "MANAGER", "MEMBER"] },
          user: { emailVerified: { not: null }, email: { not: null } },
        },
        select: { user: { select: { email: true } } },
      });
      const apiKey = process.env.RESEND_API_KEY;
      const from = process.env.DEAL_INTELLIGENCE_EMAIL_FROM;
      if (membership?.user.email) {
        if (!apiKey || !from) delivery.email_notification = "unavailable";
        else {
          try {
            const { Resend } = await import("resend");
            const result = await new Resend(apiKey).emails.send(
              {
                to: membership.user.email,
                from,
                subject: "New activity in Deal Intelligence",
                text: "A workflow assigned to you detected activity in your workspace. Sign in to Papermark and open Deal Intelligence to review it.",
              },
              { idempotencyKey: `deal-intelligence/${eventId}` },
            );
            delivery.email_notification = result.error ? "failed" : "submitted";
          } catch {
            delivery.email_notification = "failed";
          }
        }
      }
    }
  }

  if (input.actions.includes("authorized_webhook")) {
    delivery.authorized_webhook = "not-authorized";
    if (
      authorized("authorized_webhook") &&
      automation?.webhookId &&
      parsed.success &&
      parsed.data.webhookAuthorizationHash
    ) {
      const teamWebhooks = await getIntelligenceWebhooks(teamId);
      const webhook = await prisma.webhook.findFirst({
        where: { id: automation.webhookId, teamId },
        select: { id: true, url: true, secret: true },
      });
      if (
        webhook &&
        teamWebhooks.some((target) => target.id === webhook.id) &&
        allowedWebhookUrl(webhook.url) &&
        webhookTargetHash(webhook) === parsed.data.webhookAuthorizationHash
      ) {
        if (!process.env.QSTASH_TOKEN)
          delivery.authorized_webhook = "unavailable";
        else {
          try {
            const { qstash } = await import("@/lib/cron");
            const payload = {
              id: eventId,
              event: "deal_intelligence.triggered",
              data: { trigger, occurredAt: occurredAt.toISOString() },
            };
            const signature = await createWebhookSignature(
              webhook.secret,
              payload,
            );
            await qstash.publishJSON({
              url: webhook.url,
              body: payload,
              headers: {
                "X-Papermark-Signature": signature,
                "Upstash-Hide-Headers": "true",
              },
              deduplicationId: `deal-intelligence-${eventId}`,
            });
            delivery.authorized_webhook = "submitted";
          } catch {
            delivery.authorized_webhook = "failed";
          }
        }
      }
    }
  }
  return delivery;
}
