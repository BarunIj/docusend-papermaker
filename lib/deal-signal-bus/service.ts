import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";
import {
  canonicalizeJson,
  computeRetryBackoffMs,
  computeUsageEventHash,
  generateId,
  resolveDealSignalSigningSecret,
  sha256Hex,
  signWebhookPayload,
  validateWebhookTargetUrl,
} from "./crypto";
import type { DealSignalBusRepository } from "./repository";
import {
  DealSignalBusError,
  type CreateSubscriptionInput,
  type DeadLetterEntry,
  type DealSignalSubscriptionRecord,
  type DealSignalUsageEventRecord,
  type DeleteSubscriptionInput,
  type DispatchSignalInput,
  type DispatchSignalResult,
  type UpdateSubscriptionInput,
} from "./types";

export interface DealSignalBusServiceOptions {
  repository: DealSignalBusRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  secretProvider?: () => string;
  now?: () => number;
}

export class DealSignalBusService {
  private readonly repository: DealSignalBusRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly degradedTenants = new Set<string>();
  private readonly secretProvider: () => string;
  private readonly now: () => number;

  constructor(options: DealSignalBusServiceOptions) {
    this.repository = options.repository;
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.secretProvider =
      options.secretProvider ?? resolveDealSignalSigningSecret;
    this.now = options.now ?? (() => Date.now());
  }

  private assertRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new DealSignalBusError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team. Retry after ${decision.retryAfterSec}s.`,
      );
    }
  }

  private assertCircuitClosed(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      this.degradedTenants.add(teamId);
      throw new DealSignalBusError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "Deal signal bus is temporarily degraded for this tenant (circuit breaker open).",
      );
    }
  }

  public isTenantDegraded(teamId: string): boolean {
    return (
      this.degradedTenants.has(teamId) ||
      this.circuitBreaker.isOpen(teamId, this.now())
    );
  }

  public recordTenantFailure(teamId: string): boolean {
    const opened = this.circuitBreaker.recordFailure(teamId, this.now());
    if (opened) {
      this.degradedTenants.add(teamId);
    }
    return opened;
  }

  public recordTenantSuccess(teamId: string): void {
    this.circuitBreaker.recordSuccess(teamId);
    this.degradedTenants.delete(teamId);
  }

  private async recordUsageEvent(params: {
    teamId: string;
    subscriptionId: string | null;
    actorId: string;
    eventType: string;
    units?: number;
    idempotencyKey: string;
    metadataJson?: Record<string, unknown>;
  }): Promise<DealSignalUsageEventRecord> {
    const existing = await this.repository.findUsageEventByIdempotencyKey(
      params.teamId,
      params.idempotencyKey,
    );
    if (existing) {
      return existing;
    }
    const units = params.units ?? 1;
    const metadataJson = params.metadataJson ?? {};
    const eventHash = computeUsageEventHash({
      teamId: params.teamId,
      subscriptionId: params.subscriptionId,
      actorId: params.actorId,
      eventType: params.eventType,
      units,
      idempotencyKey: params.idempotencyKey,
      metadataJson,
    });
    return this.repository.createUsageEvent({
      teamId: params.teamId,
      subscriptionId: params.subscriptionId,
      actorId: params.actorId,
      eventType: params.eventType,
      units,
      idempotencyKey: params.idempotencyKey,
      eventHash,
      metadataJson,
    });
  }

  async listState(teamId: string): Promise<{
    subscriptions: DealSignalSubscriptionRecord[];
    usageEvents: DealSignalUsageEventRecord[];
    degraded: boolean;
    cloudEvents: CloudEventEnvelope[];
  }> {
    this.assertRateLimit(teamId);
    const [subscriptions, usageEvents] = await Promise.all([
      this.repository.listSubscriptions(teamId),
      this.repository.listUsageEvents(teamId),
    ]);
    const cloudEvents = subscriptions.map((sub) =>
      createCloudEvent({
        type: "com.docusend.deal-signal.subscription",
        source: `/teams/${teamId}/deal-signal-bus`,
        subject: sub.id,
        data: {
          id: sub.id,
          teamId: sub.teamId,
          targetUrl: sub.targetUrl,
          workflowBusTarget: sub.workflowBusTarget,
          status: sub.status,
          minDwellSeconds: sub.minDwellSeconds,
          retryCount: sub.retryCount,
          maxRetries: sub.maxRetries,
          deadLetterCount: sub.deadLetterCount,
          version: sub.version,
        },
      }),
    );
    return {
      subscriptions,
      usageEvents,
      degraded: this.isTenantDegraded(teamId),
      cloudEvents,
    };
  }

  async createSubscription(input: CreateSubscriptionInput): Promise<{
    subscription: DealSignalSubscriptionRecord;
    usageEvent: DealSignalUsageEventRecord;
    deduplicated: boolean;
    cloudEvent: CloudEventEnvelope;
  }> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    const validatedUrl = validateWebhookTargetUrl(input.targetUrl);
    const secret = this.secretProvider();

    if (input.idempotencyKey) {
      const existing = await this.repository.findSubscriptionByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        const usageEvent = await this.recordUsageEvent({
          teamId: input.teamId,
          subscriptionId: existing.id,
          actorId: input.actorId,
          eventType: "SUBSCRIPTION_CREATED",
          idempotencyKey: `sub-create:${input.idempotencyKey}`,
          metadataJson: { deduplicated: true, targetUrl: existing.targetUrl },
        });
        return {
          subscription: existing,
          usageEvent,
          deduplicated: true,
          cloudEvent: createCloudEvent({
            type: "com.docusend.deal-signal.subscription.created",
            source: `/teams/${input.teamId}/deal-signal-bus`,
            subject: existing.id,
            data: { subscription: existing, deduplicated: true },
          }),
        };
      }
    }

    const workflowBusTarget = input.workflowBusTarget ?? "R03_N8N";
    const initialEnvelope = signWebhookPayload({
      targetUrl: validatedUrl,
      workflowBusTarget,
      payload: {
        event: "subscription.registered",
        teamId: input.teamId,
        targetUrl: validatedUrl,
        workflowBusTarget,
      },
      secret,
    });

    const subscription = await this.repository.createSubscription({
      teamId: input.teamId,
      targetUrl: validatedUrl,
      workflowBusTarget,
      status: "ACTIVE",
      minDwellSeconds: input.minDwellSeconds ?? 120,
      maxRetries: input.maxRetries ?? 5,
      lastSignatureHex: initialEnvelope.signatureHex,
      signalFilterJson: input.signalFilterJson ?? {},
      idempotencyKey: input.idempotencyKey ?? null,
    });

    const usageIdempotencyKey = input.idempotencyKey
      ? `sub-create:${input.idempotencyKey}`
      : `sub-create:${subscription.id}:${generateId()}`;

    const usageEvent = await this.recordUsageEvent({
      teamId: input.teamId,
      subscriptionId: subscription.id,
      actorId: input.actorId,
      eventType: "SUBSCRIPTION_CREATED",
      idempotencyKey: usageIdempotencyKey,
      metadataJson: {
        targetUrl: validatedUrl,
        workflowBusTarget,
        minDwellSeconds: subscription.minDwellSeconds,
      },
    });

    this.recordTenantSuccess(input.teamId);

    return {
      subscription,
      usageEvent,
      deduplicated: false,
      cloudEvent: createCloudEvent({
        type: "com.docusend.deal-signal.subscription.created",
        source: `/teams/${input.teamId}/deal-signal-bus`,
        subject: subscription.id,
        data: {
          id: subscription.id,
          teamId: subscription.teamId,
          targetUrl: subscription.targetUrl,
          workflowBusTarget: subscription.workflowBusTarget,
          status: subscription.status,
          version: subscription.version,
        },
      }),
    };
  }

  async updateSubscription(input: UpdateSubscriptionInput): Promise<{
    subscription: DealSignalSubscriptionRecord;
    usageEvent: DealSignalUsageEventRecord;
    cloudEvent: CloudEventEnvelope;
  }> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    const existing = await this.repository.findSubscriptionById(
      input.teamId,
      input.id,
    );
    if (!existing) {
      throw new DealSignalBusError(
        404,
        "SUBSCRIPTION_NOT_FOUND",
        "Deal signal subscription not found for this team.",
      );
    }

    if (existing.version !== input.version) {
      throw new DealSignalBusError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version mismatch: expected ${existing.version}, received ${input.version}.`,
      );
    }

    const validatedUrl =
      input.targetUrl !== undefined
        ? validateWebhookTargetUrl(input.targetUrl)
        : undefined;

    const updated = await this.repository.updateSubscriptionOptimistic({
      teamId: input.teamId,
      id: input.id,
      expectedVersion: input.version,
      targetUrl: validatedUrl,
      workflowBusTarget: input.workflowBusTarget,
      status: input.status,
      minDwellSeconds: input.minDwellSeconds,
      maxRetries: input.maxRetries,
      signalFilterJson: input.signalFilterJson,
    });

    if (!updated) {
      throw new DealSignalBusError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        "Concurrent modification detected on deal signal subscription.",
      );
    }

    const usageEvent = await this.recordUsageEvent({
      teamId: input.teamId,
      subscriptionId: updated.id,
      actorId: input.actorId,
      eventType: "SUBSCRIPTION_UPDATED",
      idempotencyKey:
        input.idempotencyKey ?? `sub-update:${updated.id}:v${updated.version}`,
      metadataJson: {
        previousVersion: input.version,
        newVersion: updated.version,
        status: updated.status,
      },
    });

    return {
      subscription: updated,
      usageEvent,
      cloudEvent: createCloudEvent({
        type: "com.docusend.deal-signal.subscription.updated",
        source: `/teams/${input.teamId}/deal-signal-bus`,
        subject: updated.id,
        data: {
          id: updated.id,
          teamId: updated.teamId,
          status: updated.status,
          version: updated.version,
        },
      }),
    };
  }

  /**
   * Dispatches a deal signal through R38 noise filtering, HMAC-SHA256 signing,
   * retry backoff, and dead-letter queue isolation.
   */
  async dispatchSignal(
    input: DispatchSignalInput,
  ): Promise<DispatchSignalResult> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    const existing = await this.repository.findSubscriptionById(
      input.teamId,
      input.id,
    );
    if (!existing) {
      throw new DealSignalBusError(
        404,
        "SUBSCRIPTION_NOT_FOUND",
        "Deal signal subscription not found for this team.",
      );
    }
    if (existing.version !== input.version) {
      throw new DealSignalBusError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version mismatch: expected ${existing.version}, received ${input.version}.`,
      );
    }

    // R38 noise filter: dwellSeconds < minDwellSeconds is marked FILTERED_NOISE without firing webhook
    if (input.signal.dwellSeconds < existing.minDwellSeconds) {
      const updated = await this.repository.updateSubscriptionOptimistic({
        teamId: input.teamId,
        id: existing.id,
        expectedVersion: input.version,
        status: "FILTERED_NOISE",
      });
      if (!updated) {
        throw new DealSignalBusError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          "Concurrent modification detected while filtering noise signal.",
        );
      }
      const usageEvent = await this.recordUsageEvent({
        teamId: input.teamId,
        subscriptionId: updated.id,
        actorId: input.actorId,
        eventType: "SIGNAL_FILTERED_NOISE",
        idempotencyKey:
          input.idempotencyKey ??
          `signal-noise:${updated.id}:${input.signal.signalId}`,
        metadataJson: {
          signalId: input.signal.signalId,
          dwellSeconds: input.signal.dwellSeconds,
          minDwellSeconds: existing.minDwellSeconds,
        },
      });
      return {
        subscription: updated,
        outcome: "FILTERED_NOISE",
        backoffMs: null,
        signedEnvelope: null,
        usageEvent,
      };
    }

    // Failure path: retry backoff + dead-letter queue preventing retry storms
    if (input.simulateFailure) {
      const nextRetryCount = existing.retryCount + 1;
      const reachedDeadLetter = nextRetryCount >= existing.maxRetries;
      const nextQueue: DeadLetterEntry[] = [...existing.deadLetterQueueJson];
      let nextDeadLetterCount = existing.deadLetterCount;
      let backoffMs: number | null = null;

      if (reachedDeadLetter) {
        nextDeadLetterCount += 1;
        nextQueue.push({
          id: generateId(),
          signalId: input.signal.signalId,
          reason: input.failureReason ?? "MAX_RETRIES_EXCEEDED",
          retryCount: nextRetryCount,
          failedAt: new Date(this.now()).toISOString(),
          payloadHash: sha256Hex(canonicalizeJson(input.signal)),
        });
      } else {
        backoffMs = computeRetryBackoffMs(nextRetryCount);
      }

      const updated = await this.repository.updateSubscriptionOptimistic({
        teamId: input.teamId,
        id: existing.id,
        expectedVersion: input.version,
        status: reachedDeadLetter ? "DEAD_LETTERED" : "RETRYING",
        retryCount: nextRetryCount,
        deadLetterCount: nextDeadLetterCount,
        deadLetterQueueJson: nextQueue,
      });

      if (!updated) {
        throw new DealSignalBusError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          "Concurrent modification detected during retry handling.",
        );
      }

      this.recordTenantFailure(input.teamId);

      const usageEvent = await this.recordUsageEvent({
        teamId: input.teamId,
        subscriptionId: updated.id,
        actorId: input.actorId,
        eventType: reachedDeadLetter
          ? "SIGNAL_DEAD_LETTERED"
          : "SIGNAL_RETRY_SCHEDULED",
        idempotencyKey:
          input.idempotencyKey ??
          `signal-fail:${updated.id}:${input.signal.signalId}:r${nextRetryCount}`,
        metadataJson: {
          signalId: input.signal.signalId,
          retryCount: nextRetryCount,
          maxRetries: existing.maxRetries,
          backoffMs,
          reason: input.failureReason ?? "DELIVERY_FAILED",
        },
      });

      return {
        subscription: updated,
        outcome: reachedDeadLetter ? "DEAD_LETTERED" : "RETRY_SCHEDULED",
        backoffMs,
        signedEnvelope: null,
        usageEvent,
      };
    }

    // Happy path: sign webhook payload with HMAC-SHA256
    const secret = this.secretProvider();
    const webhookPayload: Record<string, unknown> = {
      teamId: input.teamId,
      subscriptionId: existing.id,
      workflowBusTarget: existing.workflowBusTarget,
      signal: input.signal,
    };
    const signedEnvelope = signWebhookPayload({
      targetUrl: existing.targetUrl,
      workflowBusTarget: existing.workflowBusTarget,
      payload: webhookPayload,
      secret,
      timestamp: new Date(this.now()).toISOString(),
    });

    const updated = await this.repository.updateSubscriptionOptimistic({
      teamId: input.teamId,
      id: existing.id,
      expectedVersion: input.version,
      status: "ACTIVE",
      retryCount: 0,
      lastSignatureHex: signedEnvelope.signatureHex,
    });
    if (!updated) {
      throw new DealSignalBusError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        "Concurrent modification detected while recording dispatched signal.",
      );
    }

    this.recordTenantSuccess(input.teamId);

    const usageEvent = await this.recordUsageEvent({
      teamId: input.teamId,
      subscriptionId: updated.id,
      actorId: input.actorId,
      eventType: "SIGNAL_DISPATCHED",
      idempotencyKey:
        input.idempotencyKey ??
        `signal-ok:${updated.id}:${input.signal.signalId}`,
      metadataJson: {
        signalId: input.signal.signalId,
        dwellSeconds: input.signal.dwellSeconds,
        signatureHex: signedEnvelope.signatureHex,
      },
    });

    return {
      subscription: updated,
      outcome: "DISPATCHED",
      backoffMs: null,
      signedEnvelope,
      usageEvent,
    };
  }

  async deleteSubscription(
    input: DeleteSubscriptionInput,
  ): Promise<{ deleted: true; id: string }> {
    this.assertRateLimit(input.teamId);

    const existing = await this.repository.findSubscriptionById(
      input.teamId,
      input.id,
    );
    if (!existing) {
      throw new DealSignalBusError(
        404,
        "SUBSCRIPTION_NOT_FOUND",
        "Deal signal subscription not found for this team.",
      );
    }
    if (input.version !== undefined && existing.version !== input.version) {
      throw new DealSignalBusError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version mismatch: expected ${existing.version}, received ${input.version}.`,
      );
    }

    const removed = await this.repository.deleteSubscriptionCascade(
      input.teamId,
      input.id,
    );
    if (!removed) {
      throw new DealSignalBusError(
        404,
        "SUBSCRIPTION_NOT_FOUND",
        "Deal signal subscription not found for this team.",
      );
    }

    return { deleted: true, id: input.id };
  }
}
