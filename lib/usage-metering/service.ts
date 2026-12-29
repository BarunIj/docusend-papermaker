import crypto from "node:crypto";

import {
  parseProviderWebhookPayload,
  verifyWebhookSignature,
} from "./billing-webhooks";
import {
  MAX_FIRST_LINK_FILE_SIZE_BYTES,
  assertWithinQuota,
  getPlanLimits,
  isUpgradeNeeded,
} from "./plan-limits";
import {
  PrismaUsageMeteringRepository,
  UsageMeteringRepository,
} from "./prisma-repository";
import {
  BillingProvider,
  BillingWebhookResult,
  FirstLinkOnboardingInput,
  FirstLinkOnboardingResult,
  HeaderBag,
  UsageMeteringError,
  UsageSummary,
} from "./types";

const THIRTY_SECONDS_MS = 30_000;
const MAX_DOCUMENT_TITLE_LENGTH = 200;

export interface UsageMeteringServiceOptions {
  now?: () => Date;
  paddleMaxAgeSeconds?: number;
}

export class UsageMeteringService {
  private readonly repo: UsageMeteringRepository;
  private readonly now: () => Date;
  private readonly paddleMaxAgeSeconds?: number;

  constructor(
    repo: UsageMeteringRepository = new PrismaUsageMeteringRepository(),
    options?: UsageMeteringServiceOptions,
  ) {
    this.repo = repo;
    this.now = options?.now ?? (() => new Date());
    this.paddleMaxAgeSeconds = options?.paddleMaxAgeSeconds;
  }

  async getUsageSummary(teamId: string): Promise<UsageSummary> {
    const cleanTeamId = teamId.trim();
    if (!cleanTeamId) {
      throw new UsageMeteringError(
        400,
        "INVALID_TEAM_ID",
        "teamId is required.",
      );
    }

    const quota = await this.repo.getOrCreateTeamQuota(cleanTeamId);
    return {
      teamId: quota.teamId,
      planTier: quota.planTier,
      billingProvider: quota.billingProvider,
      externalSubId: quota.externalSubId,
      usage: {
        links: quota.linksUsed,
        documents: quota.documentsUsed,
        datarooms: quota.dataroomsUsed,
        aiCredits: quota.aiCreditsUsed,
      },
      limits: getPlanLimits(quota.planTier),
      upgradeNeeded: isUpgradeNeeded(quota),
      version: quota.version,
    };
  }

  async createFirstLinkOnboarding(
    teamId: string,
    userId: string,
    input: FirstLinkOnboardingInput,
  ): Promise<FirstLinkOnboardingResult> {
    const startedAt = this.now();
    const cleanTeamId = teamId.trim();
    const cleanUserId = userId.trim();

    if (!cleanTeamId) {
      throw new UsageMeteringError(
        400,
        "INVALID_TEAM_ID",
        "teamId is required.",
      );
    }
    if (!cleanUserId) {
      throw new UsageMeteringError(
        400,
        "INVALID_USER_ID",
        "userId is required.",
      );
    }

    const documentTitle =
      typeof input.documentTitle === "string" ? input.documentTitle.trim() : "";
    if (
      documentTitle.length === 0 ||
      documentTitle.length > MAX_DOCUMENT_TITLE_LENGTH
    ) {
      throw new UsageMeteringError(
        400,
        "INVALID_DOCUMENT_TITLE",
        `documentTitle must be between 1 and ${MAX_DOCUMENT_TITLE_LENGTH} characters.`,
      );
    }

    if (
      typeof input.fileSizeBytes !== "number" ||
      !Number.isFinite(input.fileSizeBytes) ||
      !Number.isInteger(input.fileSizeBytes) ||
      input.fileSizeBytes <= 0
    ) {
      throw new UsageMeteringError(
        400,
        "INVALID_FILE_SIZE",
        "fileSizeBytes must be a positive integer.",
      );
    }

    if (input.fileSizeBytes > MAX_FIRST_LINK_FILE_SIZE_BYTES) {
      throw new UsageMeteringError(
        400,
        "FILE_TOO_LARGE",
        `File size exceeds the maximum allowed limit of ${MAX_FIRST_LINK_FILE_SIZE_BYTES} bytes (50MB).`,
        {
          fileSizeBytes: input.fileSizeBytes,
          maxFileSizeBytes: MAX_FIRST_LINK_FILE_SIZE_BYTES,
        },
      );
    }

    const fileName =
      typeof input.fileName === "string" && input.fileName.trim().length > 0
        ? input.fileName.trim()
        : `${documentTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.pdf`;

    // Creation and duplicate detection use the same locked quota row in production.
    if (!input.idempotencyKey) {
      const currentQuota = await this.repo.getOrCreateTeamQuota(cleanTeamId);
      assertWithinQuota(currentQuota, "documents", 1);
      assertWithinQuota(currentQuota, "links", 1);
    }

    const requestKey =
      typeof input.idempotencyKey === "string" &&
      input.idempotencyKey.trim().length > 0
        ? input.idempotencyKey.trim()
        : crypto.randomUUID();

    const baseKey = crypto
      .createHash("sha256")
      .update(JSON.stringify([cleanTeamId, cleanUserId, requestKey]))
      .digest("hex");
    const recorded = await this.repo.recordUsageAndIncrement({
      link: {
        documentId: input.documentId,
        name: documentTitle,
        fileSizeBytes: input.fileSizeBytes,
      },
      teamId: cleanTeamId,
      actorUserId: cleanUserId,
      increments: [
        {
          metric: "documents",
          delta: 1,
          idempotencyKey: `${baseKey}:documents`,
        },
        {
          metric: "links",
          delta: 1,
          idempotencyKey: `${baseKey}:links`,
        },
      ],
    });

    if (!recorded.linkId)
      throw new UsageMeteringError(
        500,
        "LINK_NOT_SAVED",
        "No stored link was returned.",
      );
    const completedAt = this.now();
    const elapsedMs = Math.max(0, completedAt.getTime() - startedAt.getTime());

    return {
      teamId: cleanTeamId,
      linkSlug: recorded.linkId,
      shareUrl: `/view/${recorded.linkId}`,
      documentTitle,
      fileName,
      fileSizeBytes: input.fileSizeBytes,
      quota: recorded.quota,
      events: recorded.events,
      timing: {
        startedAt: startedAt.toISOString(),
        completedAt: completedAt.toISOString(),
        elapsedMs,
        targetMs: THIRTY_SECONDS_MS,
        withinTarget: elapsedMs <= THIRTY_SECONDS_MS,
      },
    };
  }

  async processBillingWebhook(
    provider: BillingProvider,
    rawBody: string,
    headers: HeaderBag,
    secret: string,
  ): Promise<BillingWebhookResult> {
    verifyWebhookSignature(provider, rawBody, headers, secret, {
      nowSeconds: Math.floor(this.now().getTime() / 1000),
      maxAgeSeconds: this.paddleMaxAgeSeconds,
    });

    const parsed = parseProviderWebhookPayload(provider, rawBody);

    const existing = await this.repo.findWebhookReceipt(parsed.externalEventId);
    if (existing) {
      if (
        existing.teamId !== parsed.teamId ||
        existing.provider !== provider ||
        existing.eventType !== parsed.eventType
      ) {
        throw new UsageMeteringError(
          409,
          "EVENT_CONFLICT",
          "Conflicting billing event.",
        );
      }
      return {
        status: "duplicate",
        provider: existing.provider,
        externalEventId: existing.externalEventId,
        teamId: existing.teamId,
        eventType: existing.eventType,
        planTierApplied: existing.planTierApplied,
        deduplicated: true,
      };
    }

    const applied = await this.repo.applyBillingWebhookUpdate({
      provider: parsed.provider,
      externalEventId: parsed.externalEventId,
      teamId: parsed.teamId,
      eventType: parsed.eventType,
      planTierApplied: parsed.planTierApplied,
      externalSubId: parsed.externalSubId,
    });

    return {
      status: applied.deduplicated ? "duplicate" : "processed",
      provider: applied.receipt.provider,
      externalEventId: applied.receipt.externalEventId,
      teamId: applied.receipt.teamId,
      eventType: applied.receipt.eventType,
      planTierApplied: applied.receipt.planTierApplied,
      deduplicated: applied.deduplicated,
      quota: applied.quota,
    };
  }
}
