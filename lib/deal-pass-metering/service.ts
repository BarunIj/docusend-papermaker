import {
  assertPciFree,
  computeCanonicalWebhookPayload,
  computeHmacSha256Hex,
  computeUsageEventHash,
  generateIdempotencyKey,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "./crypto";
import {
  ANNUAL_PLAN_PRICE_CENTS,
  DEFAULT_CURRENCY,
  DEFAULT_PRICE_CENTS,
  DEFAULT_SKU_CODE,
  DealPassError,
  PASS_DURATION_DAYS,
  PASS_DURATION_MS,
  type CreateDealPassInput,
  type DealPassRepository,
  type DealPassStatusResponse,
  type DealPassSubscriptionRecord,
  type DealPassSummary,
  type DealPassUsageEventRecord,
  type RecordUsageInput,
  type UpdateDealPassInput,
} from "./types";

interface TenantBucket {
  tokens: number;
  lastRefillMs: number;
}

interface TenantCircuit {
  failures: number[];
  openedAtMs: number | null;
}

export interface DealPassServiceOptions {
  signingSecret?: string;
  env?: Record<string, string | undefined>;
  clock?: () => Date;
  circuitBreakerThreshold?: number;
  circuitBreakerWindowMs?: number;
  circuitBreakerCooldownMs?: number;
  rateLimitMaxTokens?: number;
  rateLimitRefillPerSecond?: number;
}

export class DealPassMeteringService {
  private readonly repo: DealPassRepository;
  private readonly explicitSecret?: string;
  private readonly env?: Record<string, string | undefined>;
  private readonly clock: () => Date;

  private readonly cbThreshold: number;
  private readonly cbWindowMs: number;
  private readonly cbCooldownMs: number;

  private readonly rlMaxTokens: number;
  private readonly rlRefillPerSec: number;

  private readonly circuits = new Map<string, TenantCircuit>();
  private readonly degradedTenants = new Set<string>();
  private readonly buckets = new Map<string, TenantBucket>();

  constructor(repo: DealPassRepository, options: DealPassServiceOptions = {}) {
    this.repo = repo;
    this.explicitSecret = options.signingSecret;
    this.env = options.env;
    this.clock = options.clock ?? (() => new Date());

    this.cbThreshold = options.circuitBreakerThreshold ?? 5;
    this.cbWindowMs = options.circuitBreakerWindowMs ?? 30_000;
    this.cbCooldownMs = options.circuitBreakerCooldownMs ?? 30_000;

    this.rlMaxTokens = options.rateLimitMaxTokens ?? 30;
    this.rlRefillPerSec = options.rateLimitRefillPerSecond ?? 10;
  }

  private getSigningSecret(): string {
    if (this.explicitSecret !== undefined) {
      if (!this.explicitSecret.trim()) {
        return resolveSigningSecret(undefined, {});
      }
      return this.explicitSecret.trim();
    }
    return resolveSigningSecret(undefined, this.env ?? process.env);
  }

  private consumeRateLimit(teamId: string): void {
    const nowMs = this.clock().getTime();
    let bucket = this.buckets.get(teamId);
    if (!bucket) {
      bucket = { tokens: this.rlMaxTokens, lastRefillMs: nowMs };
      this.buckets.set(teamId, bucket);
    } else {
      const elapsedSec = Math.max(0, (nowMs - bucket.lastRefillMs) / 1000);
      bucket.tokens = Math.min(
        this.rlMaxTokens,
        bucket.tokens + elapsedSec * this.rlRefillPerSec,
      );
      bucket.lastRefillMs = nowMs;
    }

    if (bucket.tokens < 1) {
      throw new DealPassError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}. Please retry shortly.`,
      );
    }
    bucket.tokens -= 1;
  }

  private getCircuitState(teamId: string): "CLOSED" | "OPEN" | "HALF_OPEN" {
    const circuit = this.circuits.get(teamId);
    if (!circuit || circuit.openedAtMs === null) {
      return "CLOSED";
    }
    const elapsed = this.clock().getTime() - circuit.openedAtMs;
    if (elapsed >= this.cbCooldownMs) {
      return "HALF_OPEN";
    }
    return "OPEN";
  }

  private assertCircuitClosed(teamId: string): void {
    const state = this.getCircuitState(teamId);
    if (state === "OPEN") {
      throw new DealPassError(
        503,
        "CIRCUIT_OPEN",
        `Deal pass metering circuit breaker is OPEN for team ${teamId} (degraded mode).`,
      );
    }
  }

  private recordSuccess(teamId: string): void {
    this.circuits.delete(teamId);
    this.degradedTenants.delete(teamId);
  }

  private recordFailure(teamId: string): void {
    const nowMs = this.clock().getTime();
    const circuit = this.circuits.get(teamId) ?? {
      failures: [],
      openedAtMs: null,
    };
    const cutoff = nowMs - this.cbWindowMs;
    circuit.failures = circuit.failures.filter((ts) => ts >= cutoff);
    circuit.failures.push(nowMs);
    if (circuit.failures.length >= this.cbThreshold) {
      circuit.openedAtMs = nowMs;
      this.degradedTenants.add(teamId);
    }
    this.circuits.set(teamId, circuit);
  }

  private async runWithResilience<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.consumeRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    try {
      const result = await fn();
      this.recordSuccess(teamId);
      return result;
    } catch (err) {
      if (err instanceof DealPassError && err.httpStatus < 500) {
        throw err;
      }
      this.recordFailure(teamId);
      throw err;
    }
  }

  private normalizeEffectiveStatus(
    pass: DealPassSubscriptionRecord,
    now: Date,
  ): DealPassSubscriptionRecord {
    if (pass.status === "ACTIVE" && pass.expiresAt.getTime() <= now.getTime()) {
      return { ...pass, status: "EXPIRED" };
    }
    return pass;
  }

  private computeSummary(
    passes: DealPassSubscriptionRecord[],
    events: DealPassUsageEventRecord[],
  ): DealPassSummary {
    let activePasses = 0;
    let upgradedPasses = 0;
    let cancelledPasses = 0;
    let expiredPasses = 0;
    let totalPriceCents = 0;
    let totalAvailableCreditCents = 0;

    for (const p of passes) {
      totalPriceCents += p.priceCents;
      if (p.status === "ACTIVE") {
        activePasses += 1;
        totalAvailableCreditCents += p.annualUpgradeCreditCents;
      } else if (p.status === "UPGRADED_TO_ANNUAL") {
        upgradedPasses += 1;
      } else if (p.status === "CANCELLED") {
        cancelledPasses += 1;
      } else if (p.status === "EXPIRED") {
        expiredPasses += 1;
      }
    }

    const totalUsageUnits = events.reduce((acc, e) => acc + e.units, 0);

    return {
      activePasses,
      upgradedPasses,
      cancelledPasses,
      expiredPasses,
      totalPriceCents,
      totalAvailableCreditCents,
      totalUsageUnits,
    };
  }

  async getStatus(teamId: string): Promise<DealPassStatusResponse> {
    return this.runWithResilience(teamId, async () => {
      const now = this.clock();
      const [rawPasses, usageEvents] = await Promise.all([
        this.repo.listPassesByTeam(teamId),
        this.repo.listUsageEventsByTeam(teamId, 100),
      ]);
      const passes = rawPasses.map((p) =>
        this.normalizeEffectiveStatus(p, now),
      );
      const summary = this.computeSummary(passes, usageEvents);
      return {
        teamId,
        degraded: this.degradedTenants.has(teamId),
        circuitState: this.getCircuitState(teamId),
        summary,
        passes,
        usageEvents,
      };
    });
  }

  async createPass(
    teamId: string,
    actorId: string,
    input: CreateDealPassInput,
  ): Promise<{
    pass: DealPassSubscriptionRecord;
    event: DealPassUsageEventRecord | null;
    deduplicated: boolean;
  }> {
    assertPciFree(input, "createPass");
    const secret = this.getSigningSecret();

    return this.runWithResilience(teamId, async () => {
      const idempotencyKey =
        input.idempotencyKey?.trim() || generateIdempotencyKey();
      const existing = await this.repo.findPassByIdempotencyKey(
        teamId,
        idempotencyKey,
      );
      if (existing) {
        return {
          pass: this.normalizeEffectiveStatus(existing, this.clock()),
          event: null,
          deduplicated: true,
        };
      }

      const startsAt = this.clock();
      const expiresAt = new Date(startsAt.getTime() + PASS_DURATION_MS);
      const invoiceProviderRef = input.invoiceProviderRef?.trim() || null;
      const webhookPayload = computeCanonicalWebhookPayload({
        event: "deal_pass.created",
        teamId,
        dealId: input.dealId.trim(),
        skuCode: DEFAULT_SKU_CODE,
        priceCents: DEFAULT_PRICE_CENTS,
        currency: DEFAULT_CURRENCY,
        startsAt,
        expiresAt,
        invoiceProviderRef,
      });
      const webhookSignatureHex = computeHmacSha256Hex(webhookPayload, secret);

      const metadataJson: Record<string, unknown> = {
        ...(input.metadata ?? {}),
        dealId: input.dealId.trim(),
        skuCode: DEFAULT_SKU_CODE,
        durationDays: PASS_DURATION_DAYS,
        pciFree: true,
        provider: "invoice_ninja_r20",
      };

      const eventHash = computeUsageEventHash({
        teamId,
        passId: null,
        actorId,
        eventType: "PASS_CREATED",
        units: 1,
        idempotencyKey,
        metadataJson,
      });

      const created = await this.repo.createPassWithEvent(
        {
          teamId,
          dealId: input.dealId.trim(),
          skuCode: DEFAULT_SKU_CODE,
          priceCents: DEFAULT_PRICE_CENTS,
          currency: DEFAULT_CURRENCY,
          status: "ACTIVE",
          startsAt,
          expiresAt,
          annualUpgradeCreditCents: DEFAULT_PRICE_CENTS,
          invoiceProviderRef,
          webhookSignatureHex,
          idempotencyKey,
        },
        {
          teamId,
          actorId,
          eventType: "PASS_CREATED",
          units: 1,
          idempotencyKey,
          eventHash,
          metadataJson,
        },
      );

      return {
        pass: created.pass,
        event: created.event,
        deduplicated: false,
      };
    });
  }

  async recordUsage(
    teamId: string,
    actorId: string,
    input: RecordUsageInput,
  ): Promise<{
    pass: DealPassSubscriptionRecord;
    event: DealPassUsageEventRecord;
    deduplicated: boolean;
  }> {
    assertPciFree(input, "recordUsage");
    const secret = this.getSigningSecret();

    return this.runWithResilience(teamId, async () => {
      const pass = await this.repo.findPassById(teamId, input.passId);
      if (!pass) {
        throw new DealPassError(404, "PASS_NOT_FOUND", "Deal pass not found.");
      }

      const existingEvent = await this.repo.findUsageEventByIdempotencyKey(
        teamId,
        input.idempotencyKey,
      );
      if (existingEvent) {
        return {
          pass: this.normalizeEffectiveStatus(pass, this.clock()),
          event: existingEvent,
          deduplicated: true,
        };
      }

      const now = this.clock();
      if (pass.status !== "ACTIVE") {
        throw new DealPassError(
          409,
          "PASS_NOT_ACTIVE",
          `Cannot record usage for pass in status ${pass.status}.`,
        );
      }
      if (pass.expiresAt.getTime() <= now.getTime()) {
        throw new DealPassError(
          409,
          "PASS_EXPIRED",
          "Cannot record usage on an expired 90-day deal pass.",
        );
      }

      if (
        input.webhookPayload !== undefined ||
        input.webhookSignatureHex !== undefined
      ) {
        if (!input.webhookPayload || !input.webhookSignatureHex) {
          throw new DealPassError(
            400,
            "MISSING_WEBHOOK_SIGNATURE",
            "Both webhookPayload and webhookSignatureHex are required for webhook verification.",
          );
        }
        const parsedPayload = tryParseJsonObject(input.webhookPayload);
        if (parsedPayload) {
          assertPciFree(parsedPayload, "webhookPayload");
        } else {
          assertPciFree(input.webhookPayload, "webhookPayload");
        }
        const valid = verifyHmacSha256Hex(
          input.webhookPayload,
          input.webhookSignatureHex,
          secret,
        );
        if (!valid) {
          throw new DealPassError(
            400,
            "INVALID_WEBHOOK_SIGNATURE",
            "Invoice Ninja R20 HMAC-SHA256 webhook signature verification failed.",
          );
        }
      }

      const units = input.units ?? 1;
      const eventType =
        input.eventType ??
        (input.webhookPayload ? "WEBHOOK_VERIFIED" : "USAGE_RECORDED");
      const metadataJson: Record<string, unknown> = {
        ...(input.metadata ?? {}),
        pciFree: true,
        webhookVerified: Boolean(input.webhookPayload),
      };
      const eventHash = computeUsageEventHash({
        teamId,
        passId: pass.id,
        actorId,
        eventType,
        units,
        idempotencyKey: input.idempotencyKey,
        metadataJson,
      });

      const event = await this.repo.createUsageEvent({
        teamId,
        passId: pass.id,
        actorId,
        eventType,
        units,
        idempotencyKey: input.idempotencyKey,
        eventHash,
        metadataJson,
      });

      return { pass, event, deduplicated: false };
    });
  }

  async updatePass(
    teamId: string,
    actorId: string,
    input: UpdateDealPassInput,
  ): Promise<{
    pass: DealPassSubscriptionRecord;
    event: DealPassUsageEventRecord | null;
    appliedCreditCents?: number;
    effectiveAnnualPriceCents?: number;
  }> {
    assertPciFree(input, "updatePass");
    const secret = this.getSigningSecret();

    return this.runWithResilience(teamId, async () => {
      const existing = await this.repo.findPassById(teamId, input.passId);
      if (!existing) {
        throw new DealPassError(404, "PASS_NOT_FOUND", "Deal pass not found.");
      }

      if (existing.version !== input.version) {
        throw new DealPassError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock mismatch: expected version ${input.version}, current version is ${existing.version}.`,
        );
      }

      const now = this.clock();

      if (input.action === "UPGRADE_TO_ANNUAL") {
        if (existing.status === "UPGRADED_TO_ANNUAL") {
          throw new DealPassError(
            409,
            "ALREADY_UPGRADED",
            "Deal pass has already been upgraded to an annual plan.",
          );
        }
        if (existing.status === "CANCELLED") {
          throw new DealPassError(
            409,
            "PASS_CANCELLED",
            "Cancelled deal passes cannot be upgraded to an annual plan.",
          );
        }
        if (existing.expiresAt.getTime() <= now.getTime()) {
          throw new DealPassError(
            409,
            "PASS_EXPIRED",
            "Expired 90-day deal passes are no longer eligible for automatic upgrade credit.",
          );
        }

        const annualPlanPriceCents =
          input.annualPlanPriceCents ?? ANNUAL_PLAN_PRICE_CENTS;
        const appliedCreditCents = Math.min(
          existing.annualUpgradeCreditCents,
          annualPlanPriceCents,
        );
        const effectiveAnnualPriceCents = Math.max(
          0,
          annualPlanPriceCents - appliedCreditCents,
        );

        const metadataJson: Record<string, unknown> = {
          ...(input.metadata ?? {}),
          appliedCreditCents,
          annualPlanPriceCents,
          effectiveAnnualPriceCents,
          pciFree: true,
        };
        const eventHash = computeUsageEventHash({
          teamId,
          passId: existing.id,
          actorId,
          eventType: "UPGRADE_TO_ANNUAL",
          units: 1,
          idempotencyKey: input.idempotencyKey,
          metadataJson,
        });

        const updated = await this.repo.updatePassOptimistic(
          teamId,
          existing.id,
          input.version,
          {
            status: "UPGRADED_TO_ANNUAL",
            annualUpgradeCreditCents: 0,
            upgradedToAnnualAt: now,
          },
          {
            teamId,
            actorId,
            eventType: "UPGRADE_TO_ANNUAL",
            units: 1,
            idempotencyKey: input.idempotencyKey,
            eventHash,
            metadataJson,
          },
        );
        if (!updated) {
          throw new DealPassError(
            409,
            "VERSION_CONFLICT",
            "Concurrent modification detected while upgrading deal pass.",
          );
        }
        return {
          ...updated,
          appliedCreditCents,
          effectiveAnnualPriceCents,
        };
      }

      if (input.action === "CANCEL") {
        if (existing.status === "CANCELLED") {
          throw new DealPassError(
            409,
            "ALREADY_CANCELLED",
            "Deal pass is already cancelled.",
          );
        }
        const metadataJson: Record<string, unknown> = {
          ...(input.metadata ?? {}),
          pciFree: true,
        };
        const eventHash = computeUsageEventHash({
          teamId,
          passId: existing.id,
          actorId,
          eventType: "PASS_CANCELLED",
          units: 0,
          idempotencyKey: input.idempotencyKey,
          metadataJson,
        });
        const updated = await this.repo.updatePassOptimistic(
          teamId,
          existing.id,
          input.version,
          { status: "CANCELLED" },
          {
            teamId,
            actorId,
            eventType: "PASS_CANCELLED",
            units: 0,
            idempotencyKey: input.idempotencyKey,
            eventHash,
            metadataJson,
          },
        );
        if (!updated) {
          throw new DealPassError(
            409,
            "VERSION_CONFLICT",
            "Concurrent modification detected while cancelling deal pass.",
          );
        }
        return updated;
      }

      if (input.action === "UPDATE_INVOICE_REF") {
        const ref = input.invoiceProviderRef.trim();
        const webhookPayload = computeCanonicalWebhookPayload({
          event: "deal_pass.invoice_updated",
          teamId,
          dealId: existing.dealId,
          skuCode: existing.skuCode,
          priceCents: existing.priceCents,
          currency: existing.currency,
          startsAt: existing.startsAt,
          expiresAt: existing.expiresAt,
          invoiceProviderRef: ref,
        });
        const webhookSignatureHex = computeHmacSha256Hex(
          webhookPayload,
          secret,
        );
        const metadataJson: Record<string, unknown> = {
          ...(input.metadata ?? {}),
          invoiceProviderRef: ref,
          pciFree: true,
        };
        const eventHash = computeUsageEventHash({
          teamId,
          passId: existing.id,
          actorId,
          eventType: "INVOICE_REF_UPDATED",
          units: 0,
          idempotencyKey: input.idempotencyKey,
          metadataJson,
        });
        const updated = await this.repo.updatePassOptimistic(
          teamId,
          existing.id,
          input.version,
          { invoiceProviderRef: ref, webhookSignatureHex },
          {
            teamId,
            actorId,
            eventType: "INVOICE_REF_UPDATED",
            units: 0,
            idempotencyKey: input.idempotencyKey,
            eventHash,
            metadataJson,
          },
        );
        if (!updated) {
          throw new DealPassError(
            409,
            "VERSION_CONFLICT",
            "Concurrent modification detected while updating invoice reference.",
          );
        }
        return updated;
      }

      // VERIFY_WEBHOOK
      const parsedPayload = tryParseJsonObject(input.webhookPayload);
      if (parsedPayload) {
        assertPciFree(parsedPayload, "webhookPayload");
      } else {
        assertPciFree(input.webhookPayload, "webhookPayload");
      }
      const valid = verifyHmacSha256Hex(
        input.webhookPayload,
        input.webhookSignatureHex,
        secret,
      );
      if (!valid) {
        throw new DealPassError(
          400,
          "INVALID_WEBHOOK_SIGNATURE",
          "Invoice Ninja R20 HMAC-SHA256 webhook signature verification failed.",
        );
      }

      const metadataJson: Record<string, unknown> = {
        ...(input.metadata ?? {}),
        webhookVerified: true,
        pciFree: true,
      };
      const eventHash = computeUsageEventHash({
        teamId,
        passId: existing.id,
        actorId,
        eventType: "WEBHOOK_VERIFIED",
        units: 1,
        idempotencyKey: input.idempotencyKey,
        metadataJson,
      });

      const updated = await this.repo.updatePassOptimistic(
        teamId,
        existing.id,
        input.version,
        { webhookSignatureHex: input.webhookSignatureHex.toLowerCase() },
        {
          teamId,
          actorId,
          eventType: "WEBHOOK_VERIFIED",
          units: 1,
          idempotencyKey: input.idempotencyKey,
          eventHash,
          metadataJson,
        },
      );
      if (!updated) {
        throw new DealPassError(
          409,
          "VERSION_CONFLICT",
          "Concurrent modification detected while recording webhook verification.",
        );
      }
      return updated;
    });
  }

  async deletePass(
    teamId: string,
    _actorId: string,
    passId: string,
  ): Promise<{ deleted: true; passId: string }> {
    return this.runWithResilience(teamId, async () => {
      const deleted = await this.repo.deletePassCascade(teamId, passId);
      if (!deleted) {
        throw new DealPassError(404, "PASS_NOT_FOUND", "Deal pass not found.");
      }
      return { deleted: true, passId };
    });
  }
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}
