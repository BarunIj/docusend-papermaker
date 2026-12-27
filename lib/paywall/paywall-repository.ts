import crypto from "crypto";
import { z } from "zod";

export const PaywallProviderSchema = z.enum([
  "STRIPE_CONNECT",
  "GUMROAD",
  "LEMON_SQUEEZY",
]);
export type PaywallProvider = z.infer<typeof PaywallProviderSchema>;

export const PaywallBillingIntervalSchema = z.enum([
  "ONE_TIME",
  "MONTHLY",
  "YEARLY",
]);
export type PaywallBillingInterval = z.infer<
  typeof PaywallBillingIntervalSchema
>;

export const PaywallPurchaseStatusSchema = z.enum([
  "PENDING",
  "PAID",
  "REFUNDED",
  "REVOKED",
  "EXPIRED",
]);
export type PaywallPurchaseStatus = z.infer<typeof PaywallPurchaseStatusSchema>;

export const UpsertPaywallConfigInputSchema = z.object({
  enabled: z.boolean().default(true),
  provider: PaywallProviderSchema.default("STRIPE_CONNECT"),
  priceCents: z.number().int().min(100).max(100_000_000),
  currency: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/)
    .transform((v) => v.toUpperCase())
    .default("USD"),
  billingInterval: PaywallBillingIntervalSchema.default("ONE_TIME"),
  platformFeeBps: z.number().int().min(200).max(500).default(300),
  stripeConnectAccountId: z
    .string()
    .trim()
    .regex(/^acct_[A-Za-z0-9]+$/)
    .nullable()
    .optional(),
  stripePriceId: z.string().trim().min(3).max(120).nullable().optional(),
  externalProductId: z.string().trim().min(2).max(160).nullable().optional(),
  headline: z.string().trim().min(1).max(140).nullable().optional(),
  description: z.string().trim().min(1).max(600).nullable().optional(),
});

export type UpsertPaywallConfigInput = z.infer<
  typeof UpsertPaywallConfigInputSchema
>;

export interface PaywallConfigRecord {
  id: string;
  teamId: string;
  linkId: string;
  enabled: boolean;
  provider: PaywallProvider;
  priceCents: number;
  currency: string;
  billingInterval: PaywallBillingInterval;
  platformFeeBps: number;
  stripeConnectAccountId: string | null;
  stripePriceId: string | null;
  externalProductId: string | null;
  headline: string | null;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaywallPurchaseRecord {
  id: string;
  teamId: string;
  linkId: string;
  paywallConfigId: string;
  buyerEmail: string;
  provider: PaywallProvider;
  externalCheckoutId: string;
  externalPaymentIntentId: string | null;
  amountCents: number;
  platformFeeCents: number;
  currency: string;
  status: PaywallPurchaseStatus;
  licenseKeyHash: string | null;
  accessTokenHash: string | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaywallWebhookEventRecord {
  id: string;
  provider: PaywallProvider;
  externalEventId: string;
  eventType: string;
  payloadHash: string;
  status: string;
  processedAt: Date;
}

export interface LinkOwnershipInfo {
  document?: { type: string | null } | null;
  id: string;
  teamId: string | null;
  documentId: string | null;
  dataroomId: string | null;
  name: string | null;
  isArchived: boolean;
  deletedAt: Date | null;
}

export interface PaywallRepository {
  findLinkById(linkId: string): Promise<LinkOwnershipInfo | null>;
  findConfigByLinkId(linkId: string): Promise<PaywallConfigRecord | null>;
  upsertConfig(
    teamId: string,
    linkId: string,
    input: UpsertPaywallConfigInput,
  ): Promise<PaywallConfigRecord>;
  disableConfig(
    teamId: string,
    linkId: string,
  ): Promise<PaywallConfigRecord | null>;
  createPurchase(
    data: Omit<PaywallPurchaseRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<PaywallPurchaseRecord>;
  findPurchaseById(id: string): Promise<PaywallPurchaseRecord | null>;
  findPurchaseByCheckoutId(
    externalCheckoutId: string,
  ): Promise<PaywallPurchaseRecord | null>;
  findPurchaseByPaymentIntentId(
    paymentIntentId: string,
  ): Promise<PaywallPurchaseRecord | null>;
  findActivePurchaseForBuyer(
    linkId: string,
    buyerEmail: string,
  ): Promise<PaywallPurchaseRecord | null>;
  updatePurchaseStatus(
    id: string,
    patch: {
      status: PaywallPurchaseStatus;
      externalPaymentIntentId?: string | null;
      accessTokenHash?: string | null;
      expiresAt?: Date | null;
      revokedAt?: Date | null;
    },
  ): Promise<PaywallPurchaseRecord>;
  listPurchasesByLink(linkId: string): Promise<PaywallPurchaseRecord[]>;
  findWebhookEvent(
    externalEventId: string,
  ): Promise<PaywallWebhookEventRecord | null>;
  recordWebhookEvent(data: {
    provider: PaywallProvider;
    externalEventId: string;
    eventType: string;
    payloadHash: string;
    status: string;
  }): Promise<PaywallWebhookEventRecord>;
}

interface DynamicPrismaClient {
  link: {
    findUnique(
      args: Record<string, unknown>,
    ): Promise<LinkOwnershipInfo | null>;
  };
  paywallConfig: {
    findUnique(
      args: Record<string, unknown>,
    ): Promise<PaywallConfigRecord | null>;
    upsert(args: Record<string, unknown>): Promise<PaywallConfigRecord>;
    updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  };
  paywallPurchase: {
    create(args: Record<string, unknown>): Promise<PaywallPurchaseRecord>;
    findUnique(
      args: Record<string, unknown>,
    ): Promise<PaywallPurchaseRecord | null>;
    findFirst(
      args: Record<string, unknown>,
    ): Promise<PaywallPurchaseRecord | null>;
    update(args: Record<string, unknown>): Promise<PaywallPurchaseRecord>;
    findMany(args: Record<string, unknown>): Promise<PaywallPurchaseRecord[]>;
  };
  paywallWebhookEvent: {
    findUnique(
      args: Record<string, unknown>,
    ): Promise<PaywallWebhookEventRecord | null>;
    create(args: Record<string, unknown>): Promise<PaywallWebhookEventRecord>;
  };
}

/**
 * Production Prisma-backed repository wired directly to Papermark's Postgres instance (`@/lib/prisma`).
 */
export class PrismaPaywallRepository implements PaywallRepository {
  private readonly db: DynamicPrismaClient;

  constructor(prismaClient: unknown) {
    this.db = prismaClient as DynamicPrismaClient;
  }

  async findLinkById(linkId: string): Promise<LinkOwnershipInfo | null> {
    return this.db.link.findUnique({
      where: { id: linkId },
      select: {
        id: true,
        teamId: true,
        documentId: true,
        document: { select: { type: true } },
        dataroomId: true,
        name: true,
        isArchived: true,
        deletedAt: true,
      },
    });
  }

  async findConfigByLinkId(
    linkId: string,
  ): Promise<PaywallConfigRecord | null> {
    return this.db.paywallConfig.findUnique({ where: { linkId } });
  }

  async upsertConfig(
    teamId: string,
    linkId: string,
    input: UpsertPaywallConfigInput,
  ): Promise<PaywallConfigRecord> {
    return this.db.paywallConfig.upsert({
      where: { linkId },
      create: {
        teamId,
        linkId,
        enabled: input.enabled,
        provider: input.provider,
        priceCents: input.priceCents,
        currency: input.currency,
        billingInterval: input.billingInterval,
        platformFeeBps: input.platformFeeBps,
        stripeConnectAccountId: input.stripeConnectAccountId ?? null,
        stripePriceId: input.stripePriceId ?? null,
        externalProductId: input.externalProductId ?? null,
        headline: input.headline ?? null,
        description: input.description ?? null,
      },
      update: {
        enabled: input.enabled,
        provider: input.provider,
        priceCents: input.priceCents,
        currency: input.currency,
        billingInterval: input.billingInterval,
        platformFeeBps: input.platformFeeBps,
        stripeConnectAccountId: input.stripeConnectAccountId ?? null,
        stripePriceId: input.stripePriceId ?? null,
        externalProductId: input.externalProductId ?? null,
        headline: input.headline ?? null,
        description: input.description ?? null,
      },
    });
  }

  async disableConfig(
    teamId: string,
    linkId: string,
  ): Promise<PaywallConfigRecord | null> {
    const res = await this.db.paywallConfig.updateMany({
      where: { teamId, linkId },
      data: { enabled: false },
    });
    if (res.count === 0) {
      return null;
    }
    return this.db.paywallConfig.findUnique({ where: { linkId } });
  }

  async createPurchase(
    data: Omit<PaywallPurchaseRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<PaywallPurchaseRecord> {
    return this.db.paywallPurchase.create({ data });
  }

  async findPurchaseById(id: string): Promise<PaywallPurchaseRecord | null> {
    return this.db.paywallPurchase.findUnique({ where: { id } });
  }

  async findPurchaseByCheckoutId(
    externalCheckoutId: string,
  ): Promise<PaywallPurchaseRecord | null> {
    return this.db.paywallPurchase.findUnique({
      where: { externalCheckoutId },
    });
  }

  async findPurchaseByPaymentIntentId(
    paymentIntentId: string,
  ): Promise<PaywallPurchaseRecord | null> {
    return this.db.paywallPurchase.findFirst({
      where: { externalPaymentIntentId: paymentIntentId },
    });
  }

  async findActivePurchaseForBuyer(
    linkId: string,
    buyerEmail: string,
  ): Promise<PaywallPurchaseRecord | null> {
    return this.db.paywallPurchase.findFirst({
      where: {
        linkId,
        buyerEmail: buyerEmail.toLowerCase(),
        status: "PAID",
        revokedAt: null,
      },
      orderBy: { createdAt: "desc" },
    });
  }

  async updatePurchaseStatus(
    id: string,
    patch: {
      status: PaywallPurchaseStatus;
      externalPaymentIntentId?: string | null;
      accessTokenHash?: string | null;
      expiresAt?: Date | null;
      revokedAt?: Date | null;
    },
  ): Promise<PaywallPurchaseRecord> {
    return this.db.paywallPurchase.update({
      where: { id },
      data: patch,
    });
  }

  async listPurchasesByLink(linkId: string): Promise<PaywallPurchaseRecord[]> {
    return this.db.paywallPurchase.findMany({
      where: { linkId },
      orderBy: { createdAt: "desc" },
    });
  }

  async findWebhookEvent(
    externalEventId: string,
  ): Promise<PaywallWebhookEventRecord | null> {
    return this.db.paywallWebhookEvent.findUnique({
      where: { externalEventId },
    });
  }

  async recordWebhookEvent(data: {
    provider: PaywallProvider;
    externalEventId: string;
    eventType: string;
    payloadHash: string;
    status: string;
  }): Promise<PaywallWebhookEventRecord> {
    return this.db.paywallWebhookEvent.create({ data });
  }
}

/**
 * In-memory test double ONLY (never used as production default).
 */
export class InMemoryPaywallRepository implements PaywallRepository {
  public readonly links = new Map<string, LinkOwnershipInfo>();
  public readonly configs = new Map<string, PaywallConfigRecord>();
  public readonly purchases = new Map<string, PaywallPurchaseRecord>();
  public readonly webhooks = new Map<string, PaywallWebhookEventRecord>();

  seedLink(link: LinkOwnershipInfo): void {
    this.links.set(link.id, link);
  }

  async findLinkById(linkId: string): Promise<LinkOwnershipInfo | null> {
    return this.links.get(linkId) ?? null;
  }

  async findConfigByLinkId(
    linkId: string,
  ): Promise<PaywallConfigRecord | null> {
    return this.configs.get(linkId) ?? null;
  }

  async upsertConfig(
    teamId: string,
    linkId: string,
    input: UpsertPaywallConfigInput,
  ): Promise<PaywallConfigRecord> {
    const existing = this.configs.get(linkId);
    const now = new Date();
    const rec: PaywallConfigRecord = {
      id: existing
        ? existing.id
        : `pwcfg_${crypto.randomBytes(8).toString("hex")}`,
      teamId,
      linkId,
      enabled: input.enabled,
      provider: input.provider,
      priceCents: input.priceCents,
      currency: input.currency,
      billingInterval: input.billingInterval,
      platformFeeBps: input.platformFeeBps,
      stripeConnectAccountId: input.stripeConnectAccountId ?? null,
      stripePriceId: input.stripePriceId ?? null,
      externalProductId: input.externalProductId ?? null,
      headline: input.headline ?? null,
      description: input.description ?? null,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };
    this.configs.set(linkId, rec);
    return rec;
  }

  async disableConfig(
    teamId: string,
    linkId: string,
  ): Promise<PaywallConfigRecord | null> {
    const existing = this.configs.get(linkId);
    if (!existing || existing.teamId !== teamId) {
      return null;
    }
    const updated: PaywallConfigRecord = {
      ...existing,
      enabled: false,
      updatedAt: new Date(),
    };
    this.configs.set(linkId, updated);
    return updated;
  }

  async createPurchase(
    data: Omit<PaywallPurchaseRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<PaywallPurchaseRecord> {
    const now = new Date();
    const rec: PaywallPurchaseRecord = {
      ...data,
      id: `pwp_${crypto.randomBytes(8).toString("hex")}`,
      createdAt: now,
      updatedAt: now,
    };
    this.purchases.set(rec.id, rec);
    return rec;
  }

  async findPurchaseById(id: string): Promise<PaywallPurchaseRecord | null> {
    return this.purchases.get(id) ?? null;
  }

  async findPurchaseByCheckoutId(
    externalCheckoutId: string,
  ): Promise<PaywallPurchaseRecord | null> {
    for (const rec of Array.from(this.purchases.values())) {
      if (rec.externalCheckoutId === externalCheckoutId) {
        return rec;
      }
    }
    return null;
  }

  async findPurchaseByPaymentIntentId(
    paymentIntentId: string,
  ): Promise<PaywallPurchaseRecord | null> {
    for (const rec of Array.from(this.purchases.values())) {
      if (rec.externalPaymentIntentId === paymentIntentId) {
        return rec;
      }
    }
    return null;
  }

  async findActivePurchaseForBuyer(
    linkId: string,
    buyerEmail: string,
  ): Promise<PaywallPurchaseRecord | null> {
    const target = buyerEmail.toLowerCase();
    const matches = Array.from(this.purchases.values())
      .filter(
        (p) =>
          p.linkId === linkId &&
          p.buyerEmail.toLowerCase() === target &&
          p.status === "PAID" &&
          p.revokedAt === null,
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return matches[0] ?? null;
  }

  async updatePurchaseStatus(
    id: string,
    patch: {
      status: PaywallPurchaseStatus;
      externalPaymentIntentId?: string | null;
      accessTokenHash?: string | null;
      expiresAt?: Date | null;
      revokedAt?: Date | null;
    },
  ): Promise<PaywallPurchaseRecord> {
    const existing = this.purchases.get(id);
    if (!existing) {
      throw new Error(`Purchase ${id} not found`);
    }
    const updated: PaywallPurchaseRecord = {
      ...existing,
      status: patch.status,
      externalPaymentIntentId:
        patch.externalPaymentIntentId !== undefined
          ? patch.externalPaymentIntentId
          : existing.externalPaymentIntentId,
      accessTokenHash:
        patch.accessTokenHash !== undefined
          ? patch.accessTokenHash
          : existing.accessTokenHash,
      expiresAt:
        patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt,
      revokedAt:
        patch.revokedAt !== undefined ? patch.revokedAt : existing.revokedAt,
      updatedAt: new Date(),
    };
    this.purchases.set(id, updated);
    return updated;
  }

  async listPurchasesByLink(linkId: string): Promise<PaywallPurchaseRecord[]> {
    return Array.from(this.purchases.values())
      .filter((p) => p.linkId === linkId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async findWebhookEvent(
    externalEventId: string,
  ): Promise<PaywallWebhookEventRecord | null> {
    return this.webhooks.get(externalEventId) ?? null;
  }

  async recordWebhookEvent(data: {
    provider: PaywallProvider;
    externalEventId: string;
    eventType: string;
    payloadHash: string;
    status: string;
  }): Promise<PaywallWebhookEventRecord> {
    const rec: PaywallWebhookEventRecord = {
      id: `pwwh_${crypto.randomBytes(8).toString("hex")}`,
      provider: data.provider,
      externalEventId: data.externalEventId,
      eventType: data.eventType,
      payloadHash: data.payloadHash,
      status: data.status,
      processedAt: new Date(),
    };
    this.webhooks.set(data.externalEventId, rec);
    return rec;
  }
}
