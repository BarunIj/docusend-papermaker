import { z } from "zod";

import {
  PAYWALL_COOKIE_NAME,
  buildPaywallAccessCookie,
  extractCookieValue,
  sha256Hex,
  signViewerEntitlementToken,
  verifyHmacSha256WebhookSignature,
  verifyStripeWebhookSignature,
  verifyViewerEntitlementToken,
} from "@/lib/paywall/paywall-crypto";
import {
  PaywallConfigRecord,
  PaywallProvider,
  PaywallPurchaseRecord,
  PaywallRepository,
  PrismaPaywallRepository,
  UpsertPaywallConfigInput,
  UpsertPaywallConfigInputSchema,
} from "@/lib/paywall/paywall-repository";

// Check the live purchase before delivering protected bytes.
export async function canViewPaidDocument(
  linkId: string,
  cookie: string | null,
) {
  const { default: prisma } = await import("@/lib/prisma");
  const service = new PaywallService({
    repository: new PrismaPaywallRepository(prisma),
  });
  const result = await service.checkViewerEntitlement(linkId, cookie);
  return result.hasAccess && result.requiresPayment;
}

export class PaywallServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.name = "PaywallServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export function normalizePaywallWebhookProvider(provider: string) {
  const normalized = provider.toLowerCase();
  if (
    normalized === "stripe" ||
    normalized === "lemon_squeezy" ||
    normalized === "gumroad"
  ) {
    return normalized;
  }
  throw new PaywallServiceError(
    400,
    "UNSUPPORTED_WEBHOOK_PROVIDER",
    `Unsupported paywall webhook provider: ${provider}`,
  );
}

export const CreateCheckoutInputSchema = z.object({
  linkId: z.string().trim().min(1),
  buyerEmail: z
    .string()
    .trim()
    .email()
    .transform((v) => v.toLowerCase()),
  successUrl: z.string().trim().url().optional(),
  cancelUrl: z.string().trim().url().optional(),
  gumroadLicenseKey: z.string().trim().min(4).max(160).optional(),
});

export type CreateCheckoutInput = z.infer<typeof CreateCheckoutInputSchema>;

export interface PaywallRevenueSummary {
  linkId: string;
  currency: string;
  totalGrossCents: number;
  totalPlatformFeeCents: number;
  totalNetCents: number;
  activeBuyers: number;
  refundedCount: number;
  revokedCount: number;
  pendingCount: number;
}

export interface PaywallServiceOptions {
  repository: PaywallRepository;
  fetchFn?: typeof fetch;
  stripeSecretKey?: string;
  stripeWebhookSecret?: string;
  gumroadWebhookSecret?: string;
  lemonSqueezyWebhookSecret?: string;
  signingSecret?: string;
  nowFn?: () => number;
}

export function computePlatformFeeCents(
  priceCents: number,
  platformFeeBps: number,
): number {
  return Math.round((priceCents * platformFeeBps) / 10_000);
}

export class PaywallService {
  private readonly repo: PaywallRepository;
  private readonly fetchFn: typeof fetch;
  private readonly stripeSecretKey?: string;
  private readonly stripeWebhookSecret?: string;
  private readonly gumroadWebhookSecret?: string;
  private readonly lemonSqueezyWebhookSecret?: string;
  private readonly signingSecret?: string;
  private readonly nowFn: () => number;

  constructor(options: PaywallServiceOptions) {
    this.repo = options.repository;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.stripeSecretKey =
      options.stripeSecretKey ?? process.env.STRIPE_SECRET_KEY;
    this.stripeWebhookSecret =
      options.stripeWebhookSecret ??
      process.env.STRIPE_PAYWALL_WEBHOOK_SECRET ??
      process.env.STRIPE_WEBHOOK_SECRET;
    this.gumroadWebhookSecret =
      options.gumroadWebhookSecret ?? process.env.GUMROAD_WEBHOOK_SECRET;
    this.lemonSqueezyWebhookSecret =
      options.lemonSqueezyWebhookSecret ??
      process.env.LEMON_SQUEEZY_WEBHOOK_SECRET;
    this.signingSecret = options.signingSecret;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  async getOwnerLinkPaywall(
    teamId: string,
    linkId: string,
  ): Promise<{
    config: PaywallConfigRecord | null;
    revenue: PaywallRevenueSummary;
    recentPurchases: PaywallPurchaseRecord[];
  }> {
    const link = await this.repo.findLinkById(linkId);
    if (!link || link.deletedAt) {
      throw new PaywallServiceError(404, "LINK_NOT_FOUND", "Link not found");
    }
    if (link.teamId !== teamId) {
      throw new PaywallServiceError(
        403,
        "CROSS_TEAM_LINK_FORBIDDEN",
        "Link does not belong to the authenticated team",
      );
    }

    const config = await this.repo.findConfigByLinkId(linkId);
    const purchases = await this.repo.listPurchasesByLink(linkId);
    const revenue = this.computeRevenueSummary(
      linkId,
      config?.currency ?? "USD",
      purchases,
    );

    return {
      config,
      revenue,
      recentPurchases: purchases.slice(0, 50),
    };
  }

  async upsertOwnerLinkPaywall(
    teamId: string,
    linkId: string,
    rawInput: unknown,
  ): Promise<PaywallConfigRecord> {
    const link = await this.repo.findLinkById(linkId);
    if (!link || link.deletedAt) {
      throw new PaywallServiceError(404, "LINK_NOT_FOUND", "Link not found");
    }
    if (link.teamId !== teamId) {
      throw new PaywallServiceError(
        403,
        "CROSS_TEAM_LINK_FORBIDDEN",
        "Link does not belong to the authenticated team",
      );
    }

    const parsed = UpsertPaywallConfigInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new PaywallServiceError(
        400,
        "INVALID_PAYWALL_CONFIG",
        parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; "),
      );
    }

    const input: UpsertPaywallConfigInput = parsed.data;
    if (
      input.enabled &&
      (!link.documentId ||
        link.dataroomId ||
        link.isArchived ||
        (link.document && link.document.type !== "pdf"))
    ) {
      throw new PaywallServiceError(
        400,
        "UNSUPPORTED_LINK",
        "Only active PDF document links support payments.",
      );
    }
    if (
      input.enabled &&
      (input.provider === "LEMON_SQUEEZY" ||
        input.billingInterval !== "ONE_TIME")
    ) {
      throw new PaywallServiceError(
        400,
        "UNAVAILABLE_CHECKOUT",
        "Choose one-time Stripe or Gumroad checkout.",
      );
    }
    if (
      input.enabled &&
      input.provider === "STRIPE_CONNECT" &&
      !input.stripeConnectAccountId
    ) {
      throw new PaywallServiceError(
        400,
        "MISSING_STRIPE_CONNECT_ACCOUNT",
        "stripeConnectAccountId (acct_...) is required when Stripe Connect paywall is enabled",
      );
    }
    if (
      input.enabled &&
      (input.provider === "GUMROAD" || input.provider === "LEMON_SQUEEZY") &&
      !input.externalProductId
    ) {
      throw new PaywallServiceError(
        400,
        "MISSING_EXTERNAL_PRODUCT_ID",
        `externalProductId is required when ${input.provider} paywall is enabled`,
      );
    }

    return this.repo.upsertConfig(teamId, linkId, input);
  }

  async disableOwnerLinkPaywall(
    teamId: string,
    linkId: string,
  ): Promise<PaywallConfigRecord> {
    const link = await this.repo.findLinkById(linkId);
    if (!link || link.deletedAt) {
      throw new PaywallServiceError(404, "LINK_NOT_FOUND", "Link not found");
    }
    if (link.teamId !== teamId) {
      throw new PaywallServiceError(
        403,
        "CROSS_TEAM_LINK_FORBIDDEN",
        "Link does not belong to the authenticated team",
      );
    }
    const disabled = await this.repo.disableConfig(teamId, linkId);
    if (!disabled) {
      throw new PaywallServiceError(
        404,
        "PAYWALL_CONFIG_NOT_FOUND",
        "No paywall configuration exists for this link",
      );
    }
    return disabled;
  }

  async startCheckoutOrUnlock(
    rawInput: unknown,
    cookieHeader?: string | null,
  ): Promise<{
    mode: "checkout_redirect" | "unlocked";
    checkoutUrl?: string;
    purchaseId: string;
    setCookieHeader?: string;
  }> {
    const parsed = CreateCheckoutInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new PaywallServiceError(
        400,
        "INVALID_CHECKOUT_INPUT",
        parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; "),
      );
    }
    const input = parsed.data;
    const config = await this.repo.findConfigByLinkId(input.linkId);
    if (!config || !config.enabled) {
      throw new PaywallServiceError(
        404,
        "PAYWALL_NOT_ENABLED",
        "This link does not have an active paywall",
      );
    }

    // An email address alone cannot establish purchase ownership.
    const cookie = extractCookieValue(cookieHeader, PAYWALL_COOKIE_NAME);
    const claims =
      cookie &&
      verifyViewerEntitlementToken(
        cookie,
        input.linkId,
        this.nowFn(),
        this.signingSecret,
      );
    const existingPaid = await this.repo.findActivePurchaseForBuyer(
      input.linkId,
      input.buyerEmail,
    );
    if (
      existingPaid &&
      claims &&
      claims.purchaseId === existingPaid.id &&
      claims.buyerEmail === input.buyerEmail &&
      (!existingPaid.expiresAt ||
        existingPaid.expiresAt.getTime() > this.nowFn())
    ) {
      const { setCookieHeader } = this.issueAccessCookie(existingPaid);
      return {
        mode: "unlocked",
        purchaseId: existingPaid.id,
        setCookieHeader,
      };
    }

    // Gumroad license key verification path
    if (input.gumroadLicenseKey) {
      if (config.provider !== "GUMROAD" || !config.externalProductId) {
        throw new PaywallServiceError(
          400,
          "GUMROAD_NOT_CONFIGURED",
          "Gumroad license verification is not enabled for this link",
        );
      }
      return this.verifyGumroadLicenseAndUnlock(
        config,
        input.buyerEmail,
        input.gumroadLicenseKey,
      );
    }

    if (config.provider !== "STRIPE_CONNECT") {
      throw new PaywallServiceError(
        400,
        "LICENSE_KEY_REQUIRED",
        `Provider ${config.provider} requires a valid license key or external checkout webhook`,
      );
    }

    if (!this.stripeSecretKey) {
      throw new PaywallServiceError(
        503,
        "STRIPE_NOT_CONFIGURED",
        "STRIPE_SECRET_KEY is not configured on the server",
      );
    }
    if (!config.stripeConnectAccountId) {
      throw new PaywallServiceError(
        400,
        "MISSING_STRIPE_CONNECT_ACCOUNT",
        "Owner has not completed Stripe Connect onboarding",
      );
    }
    if (!input.successUrl || !input.cancelUrl) {
      throw new PaywallServiceError(
        400,
        "MISSING_REDIRECT_URLS",
        "successUrl and cancelUrl are required for Stripe Checkout",
      );
    }

    const platformFeeCents = computePlatformFeeCents(
      config.priceCents,
      config.platformFeeBps,
    );
    const params = new URLSearchParams();
    params.set(
      "mode",
      config.billingInterval === "ONE_TIME" ? "payment" : "subscription",
    );
    params.set("customer_email", input.buyerEmail);
    params.set("success_url", input.successUrl);
    params.set("cancel_url", input.cancelUrl);
    params.set("metadata[linkId]", config.linkId);
    params.set("metadata[teamId]", config.teamId);
    params.set("metadata[paywallConfigId]", config.id);

    if (config.stripePriceId) {
      params.set("line_items[0][price]", config.stripePriceId);
      params.set("line_items[0][quantity]", "1");
    } else {
      params.set(
        "line_items[0][price_data][currency]",
        config.currency.toLowerCase(),
      );
      params.set(
        "line_items[0][price_data][unit_amount]",
        String(config.priceCents),
      );
      params.set(
        "line_items[0][price_data][product_data][name]",
        config.headline || `Access to document ${config.linkId}`,
      );
      if (config.billingInterval !== "ONE_TIME") {
        params.set(
          "line_items[0][price_data][recurring][interval]",
          config.billingInterval === "MONTHLY" ? "month" : "year",
        );
      }
      params.set("line_items[0][quantity]", "1");
    }

    if (config.billingInterval === "ONE_TIME") {
      params.set(
        "payment_intent_data[application_fee_amount]",
        String(platformFeeCents),
      );
      params.set(
        "payment_intent_data[transfer_data][destination]",
        config.stripeConnectAccountId,
      );
    } else {
      params.set(
        "subscription_data[application_fee_percent]",
        (config.platformFeeBps / 100).toFixed(2),
      );
      params.set(
        "subscription_data[transfer_data][destination]",
        config.stripeConnectAccountId,
      );
    }

    const response = await this.fetchFn(
      "https://api.stripe.com/v1/checkout/sessions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.stripeSecretKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: params.toString(),
      },
    );

    if (!response.ok) {
      throw new PaywallServiceError(
        502,
        "STRIPE_CHECKOUT_FAILED",
        `Stripe Checkout creation failed with status ${response.status}`,
      );
    }

    const session = (await response.json()) as {
      id?: string;
      url?: string;
      payment_intent?: string | null;
    };
    if (!session.id || !session.url) {
      throw new PaywallServiceError(
        502,
        "STRIPE_INVALID_RESPONSE",
        "Stripe returned an incomplete checkout session",
      );
    }

    const purchase = await this.repo.createPurchase({
      teamId: config.teamId,
      linkId: config.linkId,
      paywallConfigId: config.id,
      buyerEmail: input.buyerEmail,
      provider: "STRIPE_CONNECT",
      externalCheckoutId: session.id,
      externalPaymentIntentId: session.payment_intent ?? null,
      amountCents: config.priceCents,
      platformFeeCents,
      currency: config.currency,
      status: "PENDING",
      licenseKeyHash: null,
      accessTokenHash: null,
      expiresAt: null,
      revokedAt: null,
    });

    return {
      // The cookie is only a receipt. Access requires a PAID row on each request.
      setCookieHeader: this.issueAccessCookie(purchase).setCookieHeader,
      mode: "checkout_redirect",
      checkoutUrl: session.url,
      purchaseId: purchase.id,
    };
  }

  private async verifyGumroadLicenseAndUnlock(
    config: PaywallConfigRecord,
    buyerEmail: string,
    licenseKey: string,
  ): Promise<{
    mode: "unlocked";
    purchaseId: string;
    setCookieHeader: string;
  }> {
    const form = new URLSearchParams();
    form.set("product_id", config.externalProductId || "");
    form.set("license_key", licenseKey);
    form.set("increment_uses_count", "false");

    const response = await this.fetchFn(
      "https://api.gumroad.com/v2/licenses/verify",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      },
    );

    if (!response.ok) {
      throw new PaywallServiceError(
        403,
        "GUMROAD_LICENSE_INVALID",
        "Gumroad license key could not be verified",
      );
    }

    const body = (await response.json()) as {
      success?: boolean;
      purchase?: {
        id?: string;
        email?: string;
        refunded?: boolean;
        chargebacked?: boolean;
        subscription_ended_at?: string | null;
      };
    };

    if (
      !body.success ||
      !body.purchase?.id ||
      body.purchase.refunded ||
      body.purchase.chargebacked ||
      body.purchase.subscription_ended_at
    ) {
      throw new PaywallServiceError(
        403,
        "GUMROAD_LICENSE_REVOKED_OR_INVALID",
        "Gumroad license is invalid, refunded, or expired",
      );
    }

    const licenseEmail = (body.purchase.email || "").trim().toLowerCase();
    if (licenseEmail && licenseEmail !== buyerEmail.toLowerCase()) {
      throw new PaywallServiceError(
        403,
        "GUMROAD_EMAIL_MISMATCH",
        "License key does not match the provided email address",
      );
    }

    const checkoutId = `gumroad:${body.purchase.id}`;
    let purchase = await this.repo.findPurchaseByCheckoutId(checkoutId);
    if (!purchase) {
      purchase = await this.repo.createPurchase({
        teamId: config.teamId,
        linkId: config.linkId,
        paywallConfigId: config.id,
        buyerEmail: buyerEmail.toLowerCase(),
        provider: "GUMROAD",
        externalCheckoutId: checkoutId,
        externalPaymentIntentId: body.purchase.id,
        amountCents: config.priceCents,
        platformFeeCents: 0,
        currency: config.currency,
        status: "PAID",
        licenseKeyHash: sha256Hex(licenseKey),
        accessTokenHash: null,
        expiresAt: null,
        revokedAt: null,
      });
    } else if (
      purchase.linkId !== config.linkId ||
      purchase.teamId !== config.teamId ||
      purchase.buyerEmail !== buyerEmail.toLowerCase() ||
      purchase.licenseKeyHash !== sha256Hex(licenseKey) ||
      purchase.status !== "PAID" ||
      purchase.revokedAt
    ) {
      throw new PaywallServiceError(
        403,
        "PURCHASE_REVOKED",
        "This license purchase has been refunded or revoked",
      );
    }

    const { tokenHash, setCookieHeader } = this.issueAccessCookie(purchase);
    await this.repo.updatePurchaseStatus(purchase.id, {
      status: "PAID",
      accessTokenHash: tokenHash,
    });

    return {
      mode: "unlocked",
      purchaseId: purchase.id,
      setCookieHeader,
    };
  }

  async checkViewerEntitlement(
    linkId: string,
    cookieHeader: string | null | undefined,
  ): Promise<{
    hasAccess: boolean;
    requiresPayment: boolean;
    config: {
      provider: PaywallProvider;
      priceCents: number;
      currency: string;
      billingInterval: string;
      headline: string | null;
      description: string | null;
    } | null;
    reason?: string;
  }> {
    const config = await this.repo.findConfigByLinkId(linkId);
    if (!config || !config.enabled) {
      return { hasAccess: true, requiresPayment: false, config: null };
    }

    const publicConfig = {
      provider: config.provider,
      priceCents: config.priceCents,
      currency: config.currency,
      billingInterval: config.billingInterval,
      headline: config.headline,
      description: config.description,
    };

    const rawToken = extractCookieValue(cookieHeader, PAYWALL_COOKIE_NAME);
    if (!rawToken) {
      return {
        hasAccess: false,
        requiresPayment: true,
        config: publicConfig,
        reason: "NO_ACCESS_COOKIE",
      };
    }

    const claims = verifyViewerEntitlementToken(
      rawToken,
      linkId,
      this.nowFn(),
      this.signingSecret,
    );
    if (!claims) {
      return {
        hasAccess: false,
        requiresPayment: true,
        config: publicConfig,
        reason: "INVALID_OR_EXPIRED_TOKEN",
      };
    }

    // Always re-check live database purchase status so refunds/revocations take effect immediately!
    const purchase = await this.repo.findPurchaseById(claims.purchaseId);
    if (
      !purchase ||
      purchase.linkId !== linkId ||
      purchase.teamId !== config.teamId ||
      purchase.buyerEmail !== claims.buyerEmail ||
      purchase.paywallConfigId !== config.id ||
      purchase.status !== "PAID" ||
      purchase.revokedAt !== null ||
      (purchase.expiresAt && purchase.expiresAt.getTime() <= this.nowFn())
    ) {
      return {
        hasAccess: false,
        requiresPayment: true,
        config: publicConfig,
        reason: "ENTITLEMENT_REVOKED_OR_EXPIRED",
      };
    }

    return {
      hasAccess: true,
      requiresPayment: true,
      config: publicConfig,
    };
  }

  async processWebhook(
    providerParam: string,
    rawBody: string,
    headers: Headers,
  ): Promise<{
    processed: boolean;
    duplicate: boolean;
    eventId: string;
    action: string;
  }> {
    const normalized = normalizePaywallWebhookProvider(providerParam);
    let provider: PaywallProvider;
    if (normalized === "stripe") {
      provider = "STRIPE_CONNECT";
      const sig = verifyStripeWebhookSignature(
        rawBody,
        headers.get("stripe-signature"),
        this.stripeWebhookSecret,
        this.nowFn(),
      );
      if (!sig.valid) {
        throw new PaywallServiceError(
          401,
          sig.reason || "INVALID_STRIPE_SIGNATURE",
          "Stripe webhook signature verification failed",
        );
      }
    } else if (normalized === "lemon_squeezy") {
      provider = "LEMON_SQUEEZY";
      const sig = verifyHmacSha256WebhookSignature(
        rawBody,
        headers.get("x-signature"),
        this.lemonSqueezyWebhookSecret,
      );
      if (!sig.valid) {
        throw new PaywallServiceError(
          401,
          sig.reason || "INVALID_LEMON_SQUEEZY_SIGNATURE",
          "Lemon Squeezy webhook signature verification failed",
        );
      }
    } else {
      provider = "GUMROAD";
      const sig = verifyHmacSha256WebhookSignature(
        rawBody,
        headers.get("x-gumroad-signature"),
        this.gumroadWebhookSecret,
      );
      if (!sig.valid) {
        throw new PaywallServiceError(
          401,
          sig.reason || "INVALID_GUMROAD_SIGNATURE",
          "Gumroad webhook signature verification failed",
        );
      }
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      throw new PaywallServiceError(
        400,
        "INVALID_WEBHOOK_JSON",
        "Webhook payload is not valid JSON",
      );
    }

    const externalEventId = String(
      payload.id ||
        (payload.meta as { event_id?: string } | undefined)?.event_id ||
        "",
    ).trim();
    const eventType = String(
      payload.type ||
        (payload.meta as { event_name?: string } | undefined)?.event_name ||
        "",
    ).trim();

    if (!externalEventId || !eventType) {
      throw new PaywallServiceError(
        400,
        "MISSING_WEBHOOK_EVENT_METADATA",
        "Webhook payload must include event id and type",
      );
    }

    // Strict idempotency check for duplicate callbacks
    const existingEvent = await this.repo.findWebhookEvent(externalEventId);
    if (existingEvent) {
      if (
        existingEvent.provider !== provider ||
        existingEvent.payloadHash !== sha256Hex(rawBody)
      )
        throw new PaywallServiceError(
          409,
          "EVENT_CONFLICT",
          "Conflicting event identifier.",
        );
      return {
        processed: false,
        duplicate: true,
        eventId: externalEventId,
        action: "DUPLICATE_IGNORED",
      };
    }

    const dataObj =
      ((payload.data as { object?: Record<string, unknown> } | undefined)
        ?.object as Record<string, unknown> | undefined) ?? payload;

    let action = "NOOP";
    if (
      eventType === "checkout.session.completed" ||
      eventType === "checkout.session.async_payment_succeeded" ||
      eventType === "order_created"
    ) {
      const checkoutId = String(dataObj.id || "").trim();
      const paymentIntentId = dataObj.payment_intent
        ? String(dataObj.payment_intent)
        : null;
      const purchase = checkoutId
        ? await this.repo.findPurchaseByCheckoutId(checkoutId)
        : null;
      if (
        purchase &&
        (purchase.provider !== provider ||
          (provider === "STRIPE_CONNECT" &&
            (dataObj.payment_status !== "paid" ||
              dataObj.amount_total !== purchase.amountCents ||
              String(dataObj.currency).toUpperCase() !== purchase.currency)))
      ) {
        throw new PaywallServiceError(
          400,
          "PAYMENT_MISMATCH",
          "Payment does not match the pending checkout.",
        );
      }
      if (purchase && purchase.status === "PENDING") {
        await this.repo.updatePurchaseStatus(purchase.id, {
          status: "PAID",
          externalPaymentIntentId:
            paymentIntentId ?? purchase.externalPaymentIntentId,
        });
        action = "PURCHASE_MARKED_PAID";
      } else if (purchase && purchase.status === "REFUNDED") {
        // Out-of-order protection: never resurrect an already refunded purchase
        action = "OUT_OF_ORDER_REFUND_PRESERVED";
      }
    } else if (
      eventType === "charge.refunded" ||
      eventType === "charge.dispute.created" ||
      eventType === "customer.subscription.deleted" ||
      eventType === "order_refunded"
    ) {
      const paymentIntentId = String(
        dataObj.payment_intent || dataObj.id || "",
      ).trim();
      const checkoutId = String(dataObj.checkout_session_id || "").trim();
      const purchase =
        (paymentIntentId
          ? await this.repo.findPurchaseByPaymentIntentId(paymentIntentId)
          : null) ??
        (checkoutId
          ? await this.repo.findPurchaseByCheckoutId(checkoutId)
          : null);

      if (purchase && purchase.provider === provider) {
        const nextStatus =
          eventType === "customer.subscription.deleted"
            ? "REVOKED"
            : "REFUNDED";
        await this.repo.updatePurchaseStatus(purchase.id, {
          status: nextStatus,
          revokedAt: new Date(this.nowFn()),
        });
        action = `ENTITLEMENT_${nextStatus}`;
      }
    }

    await this.repo.recordWebhookEvent({
      provider,
      externalEventId,
      eventType,
      payloadHash: sha256Hex(rawBody),
      status: action,
    });

    return {
      processed: true,
      duplicate: false,
      eventId: externalEventId,
      action,
    };
  }

  private issueAccessCookie(purchase: PaywallPurchaseRecord): {
    tokenHash: string;
    setCookieHeader: string;
  } {
    const nowSec = Math.floor(this.nowFn() / 1000);
    const defaultExpSec = nowSec + 60 * 60 * 24 * 30;
    const expSec = purchase.expiresAt
      ? Math.min(defaultExpSec, Math.floor(purchase.expiresAt.getTime() / 1000))
      : defaultExpSec;
    const token = signViewerEntitlementToken(
      {
        linkId: purchase.linkId,
        purchaseId: purchase.id,
        buyerEmail: purchase.buyerEmail,
        exp: expSec,
      },
      this.signingSecret,
    );
    return {
      tokenHash: sha256Hex(token),
      setCookieHeader: buildPaywallAccessCookie(
        token,
        Math.max(60, expSec - nowSec),
      ),
    };
  }

  private computeRevenueSummary(
    linkId: string,
    currency: string,
    purchases: PaywallPurchaseRecord[],
  ): PaywallRevenueSummary {
    let totalGrossCents = 0;
    let totalPlatformFeeCents = 0;
    let activeBuyers = 0;
    let refundedCount = 0;
    let revokedCount = 0;
    let pendingCount = 0;

    for (let i = 0; i < purchases.length; i++) {
      const p = purchases[i];
      if (p.status === "PAID" && p.revokedAt === null) {
        totalGrossCents += p.amountCents;
        totalPlatformFeeCents += p.platformFeeCents;
        activeBuyers += 1;
      } else if (p.status === "REFUNDED") {
        refundedCount += 1;
      } else if (p.status === "REVOKED" || p.status === "EXPIRED") {
        revokedCount += 1;
      } else if (p.status === "PENDING") {
        pendingCount += 1;
      }
    }

    return {
      linkId,
      currency,
      totalGrossCents,
      totalPlatformFeeCents,
      totalNetCents: Math.max(0, totalGrossCents - totalPlatformFeeCents),
      activeBuyers,
      refundedCount,
      revokedCount,
      pendingCount,
    };
  }
}
