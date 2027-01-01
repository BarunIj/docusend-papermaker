import type { PrismaClient } from "@prisma/client";

import { assertWithinQuota } from "./plan-limits";
import {
  BillingProvider,
  BillingWebhookReceiptRecord,
  PlanTier,
  TeamPlanQuotaRecord,
  UsageMeterEventRecord,
  UsageMeteringError,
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
  link?: { documentId?: string; name: string; fileSizeBytes: number };
}

export interface RecordUsageResult {
  quota: TeamPlanQuotaRecord;
  events: UsageMeterEventRecord[];
  linkId?: string;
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

type UsagePrisma = Pick<
  PrismaClient,
  "$transaction" | "teamPlanQuota" | "billingWebhookReceipt"
>;

export class PrismaUsageMeteringRepository implements UsageMeteringRepository {
  constructor(private readonly client?: UsagePrisma) {}

  private async getClient(): Promise<UsagePrisma> {
    return this.client ?? (await import("@/lib/prisma")).default;
  }

  async getOrCreateTeamQuota(teamId: string): Promise<TeamPlanQuotaRecord> {
    const prisma = await this.getClient();
    const row = await prisma.teamPlanQuota.upsert({
      where: { teamId },
      create: {
        teamId,
        planTier: "FREE",
      },
      update: { teamId },
    });
    return toQuotaRecord(row);
  }

  async recordUsageAndIncrement(
    params: RecordUsageParams,
  ): Promise<RecordUsageResult> {
    const prisma = await this.getClient();

    return prisma.$transaction(async (tx) => {
      // Serialize first use and retries across workers, including a missing quota row.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(1, hashtext(${params.teamId}))::text`;
      const existingQuota = await tx.teamPlanQuota.upsert({
        where: { teamId: params.teamId },
        create: {
          teamId: params.teamId,
          planTier: "FREE",
        },
        update: { teamId: params.teamId },
      });

      const link = params.link;
      if (link) {
        const doc =
          link.documentId &&
          params.actorUserId &&
          (await tx.document.findFirst({
            where: {
              id: link.documentId,
              teamId: params.teamId,
              ownerId: params.actorUserId,
              hiddenInAllDocuments: false,
              versions: {
                some: {
                  isPrimary: true,
                  fileSize: BigInt(link.fileSizeBytes),
                  file: { not: "" },
                },
              },
            },
            select: { id: true },
          }));
        if (!doc)
          throw new UsageMeteringError(
            400,
            "DOCUMENT_REQUIRED",
            "Select an uploaded document with a matching primary version.",
          );
      }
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
          if (
            existingEvent.teamId !== params.teamId ||
            existingEvent.actorUserId !== (params.actorUserId ?? null) ||
            existingEvent.metric !== inc.metric ||
            existingEvent.delta !== inc.delta
          ) {
            throw new UsageMeteringError(
              409,
              "KEY_CONFLICT",
              "The request key has already been used.",
            );
          }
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

      const linkId = createdEvents.find(
        (event) => event.metric === "links",
      )?.id;
      if (link && allDeduplicated) {
        const original = await tx.link.findFirst({
          where: {
            id: linkId,
            documentId: link.documentId,
            teamId: params.teamId,
            ownerId: params.actorUserId,
            name: link.name,
            deletedAt: null,
            isArchived: false,
          },
        });
        if (!original)
          throw new UsageMeteringError(
            409,
            "KEY_CONFLICT",
            "Previous link is unavailable or request changed.",
          );
      }
      if (allDeduplicated) {
        return {
          linkId,
          quota: toQuotaRecord(existingQuota),
          events: createdEvents,
          deduplicated: true,
        };
      }

      const quota = toQuotaRecord(existingQuota);
      if (linksDelta) assertWithinQuota(quota, "links", linksDelta);
      if (documentsDelta) assertWithinQuota(quota, "documents", documentsDelta);
      if (dataroomsDelta) assertWithinQuota(quota, "datarooms", dataroomsDelta);
      if (aiCreditsDelta) assertWithinQuota(quota, "aiCredits", aiCreditsDelta);
      if (link) {
        const published = await tx.link.create({
          data: {
            id: linkId,
            teamId: params.teamId,
            ownerId: params.actorUserId,
            documentId: link.documentId,
            name: link.name,
            emailProtected: true,
            allowDownload: false,
            allowList: [],
            denyList: [],
          },
        });
        if (process.env.DOCUSEND_WORKFLOW_TARGETS && params.actorUserId) {
          const { publishLink } =
            await import("@/lib/cloudevents-outbox/operations");
          await publishLink(
            tx,
            params.teamId,
            params.actorUserId,
            published.id,
            "link:" + published.id,
          );
        }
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
        linkId,
        deduplicated: false,
      };
    });
  }

  async findWebhookReceipt(
    externalEventId: string,
  ): Promise<BillingWebhookReceiptRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.billingWebhookReceipt.findUnique({
      where: { externalEventId },
    });
    return row ? toReceiptRecord(row) : null;
  }

  async applyBillingWebhookUpdate(
    params: ApplyWebhookUpdateParams,
  ): Promise<ApplyWebhookUpdateResult> {
    const prisma = await this.getClient();

    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${params.externalEventId}))::text`;
      const existingReceipt = await tx.billingWebhookReceipt.findUnique({
        where: { externalEventId: params.externalEventId },
      });

      const currentQuota = await tx.teamPlanQuota.upsert({
        where: { teamId: params.teamId },
        create: {
          teamId: params.teamId,
          planTier: "FREE",
        },
        update: { teamId: params.teamId },
      });

      if (existingReceipt) {
        if (
          existingReceipt.teamId !== params.teamId ||
          existingReceipt.provider !== params.provider ||
          existingReceipt.eventType !== params.eventType
        )
          throw new UsageMeteringError(
            409,
            "EVENT_CONFLICT",
            "Conflicting billing event.",
          );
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
