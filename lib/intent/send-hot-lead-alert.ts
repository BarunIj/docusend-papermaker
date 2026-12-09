import { isTeamPausedById } from "@/ee/features/billing/cancellation/lib/is-team-paused";
import prisma from "@/lib/prisma";
import { log } from "@/lib/utils";
import { sendWebhooks } from "@/lib/webhook/send-webhooks";

import {
  IntentScoreResult,
  buildHotLeadFollowUpDraft,
  calculateLeadIntentScore,
} from "./intent-scoring";

export interface DispatchHotLeadAlertInput {
  teamId: string;
  linkId: string;
  viewId: string;
  documentId?: string;
  documentName: string;
  viewerName?: string | null;
  viewerEmail?: string | null;
  totalDurationMs: number;
  completionRate: number;
  highIntentPageDwellMs?: number;
  repeatVisits?: number;
  downloaded?: boolean;
  verifiedEmail?: boolean;
  topPages?: number[];
  threshold?: number;
}

export interface DispatchHotLeadAlertResult {
  intent: IntentScoreResult;
  alertDispatched: boolean;
  webhooksCount: number;
  followUpDraft: ReturnType<typeof buildHotLeadFollowUpDraft>;
}

export async function dispatchHotLeadAlert(
  input: DispatchHotLeadAlertInput,
): Promise<DispatchHotLeadAlertResult> {
  const intent = calculateLeadIntentScore({
    totalDurationMs: input.totalDurationMs,
    completionRate: input.completionRate,
    highIntentPageDwellMs: input.highIntentPageDwellMs,
    repeatVisits: input.repeatVisits,
    downloaded: input.downloaded,
    verifiedEmail: input.verifiedEmail,
    threshold: input.threshold,
  });

  const followUpDraft = buildHotLeadFollowUpDraft({
    viewerName: input.viewerName,
    viewerEmail: input.viewerEmail,
    documentName: input.documentName,
    topPages: input.topPages,
    score: intent.score,
  });

  if (!intent.isHotLead) {
    return {
      intent,
      alertDispatched: false,
      webhooksCount: 0,
      followUpDraft,
    };
  }

  try {
    const team = await prisma.team.findUnique({
      where: { id: input.teamId },
      select: { plan: true },
    });

    if (!team || team.plan === "free" || team.plan === "pro") {
      return {
        intent,
        alertDispatched: false,
        webhooksCount: 0,
        followUpDraft,
      };
    }

    const paused = await isTeamPausedById(input.teamId);
    if (paused) {
      return {
        intent,
        alertDispatched: false,
        webhooksCount: 0,
        followUpDraft,
      };
    }

    const webhooks = await prisma.webhook.findMany({
      where: {
        teamId: input.teamId,
        triggers: {
          array_contains: ["lead.hot"],
        },
      },
      select: {
        pId: true,
        url: true,
        secret: true,
      },
    });

    if (webhooks.length === 0) {
      return {
        intent,
        alertDispatched: false,
        webhooksCount: 0,
        followUpDraft,
      };
    }

    await sendWebhooks({
      webhooks,
      trigger: "lead.hot",
      data: {
        view: {
          viewedAt: new Date().toISOString(),
          viewId: input.viewId,
          email: input.viewerEmail ?? null,
          emailVerified: Boolean(input.verifiedEmail),
        },
        link: {
          id: input.linkId,
          teamId: input.teamId,
          documentId: input.documentId ?? null,
        },
        intent: {
          score: intent.score,
          tier: intent.tier,
          label: intent.label,
          signals: intent.signals,
        },
        followUpDraft,
      } as unknown as Parameters<typeof sendWebhooks>[0]["data"],
    });

    return {
      intent,
      alertDispatched: true,
      webhooksCount: webhooks.length,
      followUpDraft,
    };
  } catch (error) {
    log({
      message: `Failed to dispatch hot lead alert for team ${input.teamId}: ${error}`,
      type: "error",
      mention: true,
    });
    return {
      intent,
      alertDispatched: false,
      webhooksCount: 0,
      followUpDraft,
    };
  }
}
