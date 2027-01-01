import {
  type CloudEventEnvelope,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import { computeOutboxAuditChecksum } from "./crypto";
import {
  type CloudEventsOutboxRepository,
  PrismaCloudEventsOutboxRepository,
} from "./repository";
import type {
  DeleteOutboxQueryInput,
  EnqueueOutboxBodyInput,
  ListOutboxQueryInput,
  TransitionOutboxBodyInput,
} from "./schema";
import {
  type BackoffSchedule,
  CLOUDEVENTS_OUTBOX_EVENT_TYPE,
  type CloudEventsOutboxDTO,
  CloudEventsOutboxError,
  type CloudEventsOutboxRecord,
  type DeleteOutboxResult,
  type EnqueueOutboxResult,
  type ListOutboxResult,
  type OutboxStatus,
  type OutboxTransitionAction,
  type TransitionOutboxResult,
} from "./types";

export interface BackoffOptions {
  attempt: number;
  baseMs?: number;
  maxMs?: number;
  nowMs?: number;
  randomFn?: () => number;
}

export function computeExponentialJitterBackoff(
  options: BackoffOptions,
): BackoffSchedule {
  const attempt = Math.max(1, options.attempt);
  const baseMs = options.baseMs ?? 500;
  const maxMs = options.maxMs ?? 30_000;
  const nowMs = options.nowMs ?? Date.now();
  const randomFn = options.randomFn ?? Math.random;

  const exponentialDelay = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
  const jitterFactor = 0.5 + randomFn() * 0.5;
  const delayMs = Math.max(
    1,
    Math.min(maxMs, Math.round(exponentialDelay * jitterFactor)),
  );

  return {
    attempt,
    delayMs,
    nextAttemptAt: new Date(nowMs + delayMs).toISOString(),
  };
}

export function toCloudEventsOutboxDTO(
  record: CloudEventsOutboxRecord,
): CloudEventsOutboxDTO {
  return {
    id: record.id,
    teamId: record.teamId,
    idempotencyKey: record.idempotencyKey,
    eventType: record.eventType,
    source: record.source,
    subject: record.subject,
    attemptCount: record.attemptCount,
    maxAttempts: record.maxAttempts,
    status: record.status,
    version: record.version,
    auditChecksum: record.auditChecksum,
    payloadJson: record.payloadJson,
    createdByUserId: record.createdByUserId,
    deliveredAt: record.deliveredAt ? record.deliveredAt.toISOString() : null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function buildWorkflowCloudEvent(
  record: CloudEventsOutboxDTO,
  lifecycleAction: string,
  extra?: Record<string, unknown>,
): CloudEventEnvelope<Record<string, unknown>> {
  return createCloudEvent({
    type: CLOUDEVENTS_OUTBOX_EVENT_TYPE,
    source: record.source,
    subject: record.subject,
    data: {
      outboxId: record.id,
      teamId: record.teamId,
      idempotencyKey: record.idempotencyKey,
      eventType: record.eventType,
      status: record.status,
      attemptCount: record.attemptCount,
      maxAttempts: record.maxAttempts,
      version: record.version,
      auditChecksum: record.auditChecksum,
      lifecycleAction,
      payload: record.payloadJson,
      ...(extra ?? {}),
    },
  });
}

export interface CloudEventsOutboxServiceOptions {
  repository?: CloudEventsOutboxRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  nowFn?: () => number;
  randomFn?: () => number;
}

const ALLOWED_TRANSITION_FROM: Record<
  OutboxTransitionAction,
  readonly OutboxStatus[]
> = {
  deliver: ["PENDING", "PROCESSING", "RETRY_SCHEDULED"],
  retry: ["PENDING", "PROCESSING", "RETRY_SCHEDULED"],
  dead_letter: ["PENDING", "PROCESSING", "RETRY_SCHEDULED"],
  requeue: ["DEAD_LETTER", "CANCELLED", "RETRY_SCHEDULED"],
  cancel: ["PENDING", "PROCESSING", "RETRY_SCHEDULED", "DEAD_LETTER"],
};

export class CloudEventsOutboxService {
  private readonly repository: CloudEventsOutboxRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly nowFn: () => number;
  private readonly randomFn: () => number;

  constructor(options: CloudEventsOutboxServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaCloudEventsOutboxRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.randomFn = options.randomFn ?? (() => Math.random());
  }

  private assertTenantResilience(teamId: string): void {
    const nowMs = this.nowFn();
    const rate = this.rateLimiter.consume(teamId, 1, nowMs);
    if (!rate.allowed) {
      throw new CloudEventsOutboxError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team ${teamId}. Retry after ${rate.retryAfterSec}s.`,
        {
          retryAfterSec: rate.retryAfterSec,
          remaining: rate.remaining,
        },
      );
    }
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new CloudEventsOutboxError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        `Workflow bridge circuit breaker is open for team ${teamId}.`,
      );
    }
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof CloudEventsOutboxError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, this.nowFn());
      throw error;
    }
  }

  async list(input: ListOutboxQueryInput): Promise<ListOutboxResult> {
    this.assertTenantResilience(input.teamId);
    const { items, total } = await this.runWithCircuitBreaker(
      input.teamId,
      () =>
        this.repository.list({
          teamId: input.teamId,
          status: input.status,
          eventType: input.eventType,
          limit: input.limit,
          offset: input.offset,
        }),
    );

    return {
      items: items.map(toCloudEventsOutboxDTO),
      total,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async enqueue(
    input: EnqueueOutboxBodyInput,
    actorUserId: string,
  ): Promise<EnqueueOutboxResult> {
    this.assertTenantResilience(input.teamId);

    const auditChecksum = computeOutboxAuditChecksum({
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      eventType: input.eventType,
      source: input.source,
      subject: input.subject,
      payloadJson: input.payload,
    });

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findByIdempotencyKey(input.teamId, input.idempotencyKey),
    );

    if (existing) {
      if (existing.auditChecksum !== auditChecksum) {
        throw new CloudEventsOutboxError(
          409,
          "IDEMPOTENCY_KEY_CONFLICT",
          `Idempotency key "${input.idempotencyKey}" already exists with a different payload.`,
        );
      }
      const dto = toCloudEventsOutboxDTO(existing);
      return {
        record: dto,
        replayed: true,
        cloudEvent: buildWorkflowCloudEvent(dto, "enqueue_replayed"),
      };
    }

    const created = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        eventType: input.eventType,
        source: input.source,
        subject: input.subject,
        attemptCount: 0,
        maxAttempts: input.maxAttempts,
        status: "PENDING",
        version: 1,
        auditChecksum,
        payloadJson: input.payload,
        createdByUserId: actorUserId,
        deliveredAt: null,
      }),
    );

    const dto = toCloudEventsOutboxDTO(created);
    return {
      record: dto,
      replayed: false,
      cloudEvent: buildWorkflowCloudEvent(dto, "enqueued"),
    };
  }

  async transition(
    input: TransitionOutboxBodyInput,
    actorUserId: string,
  ): Promise<TransitionOutboxResult> {
    this.assertTenantResilience(input.teamId);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findById(input.teamId, input.id),
    );

    if (!existing) {
      throw new CloudEventsOutboxError(
        404,
        "OUTBOX_NOT_FOUND",
        `CloudEvents outbox record "${input.id}" was not found for team "${input.teamId}".`,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new CloudEventsOutboxError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version mismatch: expected ${input.expectedVersion}, found ${existing.version}.`,
        {
          expectedVersion: input.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }

    const allowedFrom = ALLOWED_TRANSITION_FROM[input.action];
    if (!allowedFrom.includes(existing.status)) {
      throw new CloudEventsOutboxError(
        409,
        "INVALID_STATE_TRANSITION",
        `Cannot apply action "${input.action}" to outbox record in status "${existing.status}".`,
        {
          currentStatus: existing.status,
          action: input.action,
        },
      );
    }

    const nowMs = this.nowFn();
    const nowDate = new Date(nowMs);
    let nextStatus: OutboxStatus = existing.status;
    let nextAttemptCount = existing.attemptCount;
    let nextDeliveredAt: Date | null = existing.deliveredAt;
    let backoff: BackoffSchedule | undefined;

    const bridgeMeta: Record<string, unknown> = {
      lastAction: input.action,
      lastActorUserId: actorUserId,
      lastTransitionAt: nowDate.toISOString(),
    };

    if (input.action === "deliver") {
      nextAttemptCount = existing.attemptCount + 1;
      nextStatus = "DELIVERED";
      nextDeliveredAt = nowDate;
    } else if (input.action === "retry") {
      nextAttemptCount = existing.attemptCount + 1;
      backoff = computeExponentialJitterBackoff({
        attempt: nextAttemptCount,
        baseMs: input.baseBackoffMs,
        maxMs: input.maxBackoffMs,
        nowMs,
        randomFn: this.randomFn,
      });
      if (input.failureReason) {
        bridgeMeta.failureReason = input.failureReason;
      }
      if (nextAttemptCount >= existing.maxAttempts) {
        nextStatus = "DEAD_LETTER";
        bridgeMeta.deadLetterReason =
          input.failureReason ?? "MAX_ATTEMPTS_EXHAUSTED";
        bridgeMeta.deadLetteredAt = nowDate.toISOString();
      } else {
        nextStatus = "RETRY_SCHEDULED";
        bridgeMeta.nextAttemptAt = backoff.nextAttemptAt;
        bridgeMeta.backoffDelayMs = backoff.delayMs;
      }
    } else if (input.action === "dead_letter") {
      nextAttemptCount = existing.attemptCount + 1;
      nextStatus = "DEAD_LETTER";
      bridgeMeta.deadLetterReason = input.failureReason ?? "MANUAL_DEAD_LETTER";
      bridgeMeta.deadLetteredAt = nowDate.toISOString();
    } else if (input.action === "requeue") {
      nextAttemptCount = 0;
      nextStatus = "PENDING";
      nextDeliveredAt = null;
      bridgeMeta.requeuedAt = nowDate.toISOString();
    } else if (input.action === "cancel") {
      nextStatus = "CANCELLED";
      if (input.failureReason) {
        bridgeMeta.cancelReason = input.failureReason;
      }
    }

    const updatedPayload: Record<string, unknown> = {
      ...existing.payloadJson,
      _workflowBridge: bridgeMeta,
    };

    const nextChecksum = computeOutboxAuditChecksum({
      teamId: existing.teamId,
      idempotencyKey: existing.idempotencyKey,
      eventType: existing.eventType,
      source: existing.source,
      subject: existing.subject,
      payloadJson: updatedPayload,
    });

    const updated = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.updateWithOptimisticLock({
        teamId: existing.teamId,
        id: existing.id,
        expectedVersion: input.expectedVersion,
        status: nextStatus,
        attemptCount: nextAttemptCount,
        deliveredAt: nextDeliveredAt,
        payloadJson: updatedPayload,
        auditChecksum: nextChecksum,
      }),
    );

    if (!updated) {
      throw new CloudEventsOutboxError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Concurrent update detected for outbox record "${input.id}".`,
      );
    }

    const dto = toCloudEventsOutboxDTO(updated);
    return {
      record: dto,
      previousStatus: existing.status,
      action: input.action,
      ...(backoff ? { backoff } : {}),
      cloudEvent: buildWorkflowCloudEvent(dto, `transition_${input.action}`, {
        previousStatus: existing.status,
        ...(backoff ? { backoff } : {}),
      }),
    };
  }

  async delete(input: DeleteOutboxQueryInput): Promise<DeleteOutboxResult> {
    this.assertTenantResilience(input.teamId);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findById(input.teamId, input.id),
    );

    if (!existing) {
      throw new CloudEventsOutboxError(
        404,
        "OUTBOX_NOT_FOUND",
        `CloudEvents outbox record "${input.id}" was not found for team "${input.teamId}".`,
      );
    }

    if (
      input.expectedVersion !== undefined &&
      existing.version !== input.expectedVersion
    ) {
      throw new CloudEventsOutboxError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version mismatch: expected ${input.expectedVersion}, found ${existing.version}.`,
        {
          expectedVersion: input.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }

    const deleted = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.delete(input.teamId, input.id, input.expectedVersion),
    );

    if (!deleted) {
      throw new CloudEventsOutboxError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Could not delete outbox record "${input.id}" due to concurrent modification.`,
      );
    }

    return {
      deleted: true,
      id: input.id,
      teamId: input.teamId,
    };
  }
}

let defaultServiceInstance: CloudEventsOutboxService | null = null;

export function getDefaultCloudEventsOutboxService(): CloudEventsOutboxService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = new CloudEventsOutboxService();
  }
  return defaultServiceInstance;
}
