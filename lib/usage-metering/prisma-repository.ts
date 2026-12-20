import {
  BillingProvider,
  BillingWebhookReceiptRecord,
  PlanTier,
  TeamPlanQuotaRecord,
  UsageMeterEventRecord,
  UsageMetric,
  isBillingProvider,
  isPlanTier,
} from "./types";

export interface UsageIncrementSpec {
  metric: UsageMetric;
  delta: number;
  idempotencyKey: string;
}

export interface RecordUsageParams {
  teamId: string;
  increments: UsageIncrementSpec[];
  actorUserId?: string;
}

export interface RecordUsageResult {
  quota: TeamPlanQuotaRecord;
  events: UsageMeterEventRecord[];
  deduplicated: boolean;
}

export interface ApplyWebhookUpdateParams {
  provider: BillingProvider;
  externalEventId: string;
  teamId: string;
  eventType: string;
  planTierApplied: PlanTier | null;
  externalSubId: string | null;
}

export interface ApplyWebhookUpdateResult {
  receipt: BillingWebhookReceiptRecord;
  quota: TeamPlanQuotaRecord;
  deduplicated: boolean;
}

export interface UsageMeteringRepository {
  getOrCreateTeamQuota(teamId: string): Promise<TeamPlanQuotaRecord>;
  recordUsageAndIncrement(
    params: RecordUsageParams,
  ): Promise<RecordUsageResult>;
  findWebhookReceipt(
    externalEventId: string,
  ): Promise<BillingWebhookReceiptRecord | null>;
  applyBillingWebhookUpdate(
    params: ApplyWebhookUpdateParams,
  ): Promise<ApplyWebhookUpdateResult>;
}

function toQuotaRecord(row: {
  id: string;
  teamId: string;
  planTier: string;
  billingProvider: string | null;
  externalSubId: string | null;
  linksUsed: number;
  documentsUsed: number;
  dataroomsUsed: number;
  aiCreditsUsed: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}): TeamPlanQuotaRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    planTier: isPlanTier(row.planTier) ? row.planTier : "FREE",
    billingProvider:
      row.billingProvider && isBillingProvider(row.billingProvider)
        ? row.billingProvider
        : null,
    externalSubId: row.externalSubId,
    linksUsed: row.linksUsed,
    documentsUsed: row.documentsUsed,
    dataroomsUsed: row.dataroomsUsed,
    aiCreditsUsed: row.aiCreditsUsed,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toEventRecord(row: {
  id: string;
  teamId: string;
  metric: string;
  delta: number;
  idempotencyKey: string;
  actorUserId: string | null;
  createdAt: Date;
}): UsageMeterEventRecord {
  const metric = (
    row.metric === "links" ||
    row.metric === "documents" ||
    row.metric === "datarooms" ||
    row.metric === "aiCredits"
      ? row.metric
      : "links"
  ) as UsageMetric;

  return {
    id: row.id,
    teamId: row.teamId,
    metric,
    delta: row.delta,
    idempotencyKey: row.idempotencyKey,
    actorUserId: row.actorUserId,
    createdAt: row.createdAt,
  };
}

function toReceiptRecord(row: {
  id: string;
  provider: string;
  externalEventId: string;
  teamId: string;
  eventType: string;
  planTierApplied: string | null;
  processedAt: Date;
}): BillingWebhookReceiptRecord {
  return {
    id: row.id,
    provider: isBillingProvider(row.provider) ? row.provider : "RAZORPAY",
    externalEventId: row.externalEventId,
    teamId: row.teamId,
    eventType: row.eventType,
    planTierApplied:
      row.planTierApplied && isPlanTier(row.planTierApplied)
        ? row.planTierApplied
        : null,
    processedAt: row.processedAt,
  };
}

export class PrismaUsageMeteringRepository implements UsageMeteringRepository {
  async getOrCreateTeamQuota(teamId: string): Promise<TeamPlanQuotaRecord> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.teamPlanQuota.upsert({
      where: { teamId },
      create: {
        teamId,
        planTier: "FREE",
      },
      update: {},
    });
    return toQuotaRecord(row);
  }

  async recordUsageAndIncrement(
    params: RecordUsageParams,
  ): Promise<RecordUsageResult> {
    const { default: prisma } = await import("@/lib/prisma");

    return prisma.$transaction(async (tx) => {
      const existingQuota = await tx.teamPlanQuota.upsert({
        where: { teamId: params.teamId },
        create: {
          teamId: params.teamId,
          planTier: "FREE",
        },
        update: {},
      });

      const createdEvents: UsageMeterEventRecord[] = [];
      let linksDelta = 0;
      let documentsDelta = 0;
      let dataroomsDelta = 0;
      let aiCreditsDelta = 0;
      let allDeduplicated = true;

      for (const inc of params.increments) {
        const existingEvent = await tx.usageMeterEvent.findUnique({
          where: { idempotencyKey: inc.idempotencyKey },
        });
        if (existingEvent) {
          createdEvents.push(toEventRecord(existingEvent));
          continue;
        }

        allDeduplicated = false;
        const created = await tx.usageMeterEvent.create({
          data: {
            teamId: params.teamId,
            metric: inc.metric,
            delta: inc.delta,
            idempotencyKey: inc.idempotencyKey,
            actorUserId: params.actorUserId ?? null,
          },
        });
        createdEvents.push(toEventRecord(created));

        if (inc.metric === "links") {
          linksDelta += inc.delta;
        } else if (inc.metric === "documents") {
          documentsDelta += inc.delta;
        } else if (inc.metric === "datarooms") {
          dataroomsDelta += inc.delta;
        } else if (inc.metric === "aiCredits") {
          aiCreditsDelta += inc.delta;
        }
      }

      if (allDeduplicated) {
        return {
          quota: toQuotaRecord(existingQuota),
          events: createdEvents,
          deduplicated: true,
        };
      }

      const updatedQuota = await tx.teamPlanQuota.update({
        where: { teamId: params.teamId },
        data: {
          linksUsed: { increment: linksDelta },
          documentsUsed: { increment: documentsDelta },
          dataroomsUsed: { increment: dataroomsDelta },
          aiCreditsUsed: { increment: aiCreditsDelta },
          version: { increment: 1 },
        },
      });

      return {
        quota: toQuotaRecord(updatedQuota),
        events: createdEvents,
        deduplicated: false,
      };
    });
  }

  async findWebhookReceipt(
    externalEventId: string,
  ): Promise<BillingWebhookReceiptRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.billingWebhookReceipt.findUnique({
      where: { externalEventId },
    });
    return row ? toReceiptRecord(row) : null;
  }

  async applyBillingWebhookUpdate(
    params: ApplyWebhookUpdateParams,
  ): Promise<ApplyWebhookUpdateResult> {
    const { default: prisma } = await import("@/lib/prisma");

    return prisma.$transaction(async (tx) => {
      const existingReceipt = await tx.billingWebhookReceipt.findUnique({
        where: { externalEventId: params.externalEventId },
      });

      const currentQuota = await tx.teamPlanQuota.upsert({
        where: { teamId: params.teamId },
        create: {
          teamId: params.teamId,
          planTier: "FREE",
        },
        update: {},
      });

      if (existingReceipt) {
        return {
          receipt: toReceiptRecord(existingReceipt),
          quota: toQuotaRecord(currentQuota),
          deduplicated: true,
        };
      }

      const receipt = await tx.billingWebhookReceipt.create({
        data: {
          provider: params.provider,
          externalEventId: params.externalEventId,
          teamId: params.teamId,
          eventType: params.eventType,
          planTierApplied: params.planTierApplied,
        },
      });

      const updatedQuota = await tx.teamPlanQuota.update({
        where: { teamId: params.teamId },
        data: {
          planTier: params.planTierApplied ?? currentQuota.planTier,
          billingProvider: params.provider,
          externalSubId: params.externalSubId ?? currentQuota.externalSubId,
          version: { increment: 1 },
        },
      });

      return {
        receipt: toReceiptRecord(receipt),
        quota: toQuotaRecord(updatedQuota),
        deduplicated: false,
      };
    });
  }
}
