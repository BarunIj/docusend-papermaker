import type { AuthenticatedTeamContext } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";
import { computeAuditChecksum, computeDkimRelaySignature } from "./crypto";
import {
  PrismaBrandedEmailRepository,
  type BrandedEmailRepository,
} from "./repository";
import {
  createBrandedEmailSchema,
  deleteBrandedEmailSchema,
  listBrandedEmailsQuerySchema,
  updateBrandedEmailStatusSchema,
} from "./schema";
import {
  BRANDED_EMAIL_EVENT_SOURCE,
  BRANDED_EMAIL_EVENT_TYPE,
  BrandedEmailServiceError,
  R35_F26_FEATURE_ID,
  type BrandedEmailDeleteResult,
  type BrandedEmailDeliveryRecord,
  type BrandedEmailDispatchResult,
  type BrandedEmailEdgeDispatchParams,
  type BrandedEmailEdgeDispatchResponse,
  type BrandedEmailEdgeTransport,
  type BrandedEmailEventData,
  type BrandedEmailListResult,
  type BrandedEmailStatus,
  type BrandedEmailUpdateResult,
} from "./types";

const DEFAULT_ENQUEUE_MS = 45;
const CIRCUIT_BREAKER_FAILURE_THRESHOLD = 5;
const CIRCUIT_BREAKER_WINDOW_MS = 30_000;
const CIRCUIT_BREAKER_OPEN_DURATION_MS = 15_000;
const RATE_LIMIT_CAPACITY = 60;
const RATE_LIMIT_REFILL_PER_SEC = 1;

class DefaultSignedEdgeTransport implements BrandedEmailEdgeTransport {
  async dispatch(
    params: BrandedEmailEdgeDispatchParams,
  ): Promise<BrandedEmailEdgeDispatchResponse> {
    return {
      accepted: true,
      enqueueMs: params.enqueueMs,
      providerMessageId: `edge_${params.idempotencyKey}`,
    };
  }
}

export interface BrandedEmailServiceOptions {
  repository?: BrandedEmailRepository;
  transport?: BrandedEmailEdgeTransport;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  return code === "P2002";
}

export class BrandedEmailService {
  private readonly repository: BrandedEmailRepository;
  private readonly transport: BrandedEmailEdgeTransport;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => number;

  constructor(options: BrandedEmailServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaBrandedEmailRepository();
    this.transport = options.transport ?? new DefaultSignedEdgeTransport();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(
        CIRCUIT_BREAKER_FAILURE_THRESHOLD,
        CIRCUIT_BREAKER_WINDOW_MS,
        CIRCUIT_BREAKER_OPEN_DURATION_MS,
      );
    this.rateLimiter =
      options.rateLimiter ??
      new TenantTokenBucketRateLimiter(
        RATE_LIMIT_CAPACITY,
        RATE_LIMIT_REFILL_PER_SEC,
      );
    this.signingSecret = options.signingSecret;
    this.now = options.now ?? (() => Date.now());
  }

  private assertTenantIsolation(
    actor: AuthenticatedTeamContext,
    requestedTeamId: string,
  ): void {
    if (actor.teamId !== requestedTeamId) {
      throw new BrandedEmailServiceError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Forbidden: cross-tenant access to branded email records is prohibited.",
      );
    }
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new BrandedEmailServiceError(
        429,
        "RATE_LIMITED",
        "Rate limit exceeded for branded email edge operations.",
        {
          retryAfterSec: decision.retryAfterSec,
          remaining: decision.remaining,
        },
      );
    }
  }

  private buildEvent(
    action: BrandedEmailEventData["action"],
    record: BrandedEmailDeliveryRecord,
    degraded: boolean,
  ) {
    return createCloudEvent<BrandedEmailEventData>({
      type: BRANDED_EMAIL_EVENT_TYPE,
      source: BRANDED_EMAIL_EVENT_SOURCE,
      subject: record.id,
      data: {
        featureId: R35_F26_FEATURE_ID,
        action,
        teamId: record.teamId,
        deliveryId: record.id,
        idempotencyKey: record.idempotencyKey,
        senderDomain: record.senderDomain,
        recipientEmail: record.recipientEmail,
        direction: record.direction,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
        degraded,
      },
    });
  }

  async listDeliveries(
    actor: AuthenticatedTeamContext,
    rawQuery: unknown,
  ): Promise<BrandedEmailListResult> {
    const parsed = listBrandedEmailsQuerySchema.parse(rawQuery);
    this.assertTenantIsolation(actor, parsed.teamId);
    this.enforceRateLimit(parsed.teamId);

    const items = await this.repository.listByTeam(parsed);
    const circuitOpen = this.circuitBreaker.isOpen(parsed.teamId, this.now());
    const degraded =
      circuitOpen || items.some((item) => item.status === "DEGRADED");

    return {
      featureId: R35_F26_FEATURE_ID,
      teamId: parsed.teamId,
      items,
      total: items.length,
      degraded,
    };
  }

  async dispatchDelivery(
    actor: AuthenticatedTeamContext,
    rawInput: unknown,
  ): Promise<BrandedEmailDispatchResult> {
    const parsed = createBrandedEmailSchema.parse(rawInput);
    this.assertTenantIsolation(actor, parsed.teamId);
    this.enforceRateLimit(parsed.teamId);

    const existing = await this.repository.findByIdempotencyKey(
      parsed.teamId,
      parsed.idempotencyKey,
    );
    if (existing) {
      const isDegraded = existing.status === "DEGRADED";
      return {
        featureId: R35_F26_FEATURE_ID,
        record: existing,
        deduplicated: true,
        degraded: isDegraded,
        event: this.buildEvent("DEDUPLICATED", existing, isDegraded),
      };
    }

    const basePayload: Record<string, unknown> = {
      ...parsed.payloadJson,
      mtaStsEnforced: true,
      mtaStsPolicy: "enforce",
    };

    const dkimSignature = computeDkimRelaySignature(
      {
        teamId: parsed.teamId,
        idempotencyKey: parsed.idempotencyKey,
        senderDomain: parsed.senderDomain,
        recipientEmail: parsed.recipientEmail,
        direction: parsed.direction,
        payloadJson: basePayload,
      },
      this.signingSecret,
    );

    const requestedEnqueueMs = parsed.enqueueMs ?? DEFAULT_ENQUEUE_MS;
    const nowMs = this.now();
    let status: BrandedEmailStatus = "QUEUED";
    let degraded = false;
    let enqueueMs = requestedEnqueueMs;
    let finalPayload: Record<string, unknown> = { ...basePayload };

    if (this.circuitBreaker.isOpen(parsed.teamId, nowMs)) {
      status = "DEGRADED";
      degraded = true;
      finalPayload = {
        ...basePayload,
        degradedReason: "CIRCUIT_BREAKER_OPEN",
        mtaStsPolicy: "degraded-circuit-open",
      };
    } else {
      try {
        const dispatchResponse = await this.transport.dispatch({
          teamId: parsed.teamId,
          idempotencyKey: parsed.idempotencyKey,
          senderDomain: parsed.senderDomain,
          recipientEmail: parsed.recipientEmail,
          direction: parsed.direction,
          dkimSignature,
          mtaStsEnforced: true,
          enqueueMs: requestedEnqueueMs,
          payloadJson: basePayload,
        });

        if (!dispatchResponse.accepted) {
          this.circuitBreaker.recordFailure(parsed.teamId, nowMs);
          status = "DEGRADED";
          degraded = true;
          enqueueMs = dispatchResponse.enqueueMs;
          finalPayload = {
            ...basePayload,
            degradedReason: dispatchResponse.reason ?? "EDGE_RELAY_REJECTED",
          };
        } else {
          this.circuitBreaker.recordSuccess(parsed.teamId);
          status = "QUEUED";
          enqueueMs = dispatchResponse.enqueueMs;
          if (dispatchResponse.providerMessageId) {
            finalPayload = {
              ...basePayload,
              providerMessageId: dispatchResponse.providerMessageId,
            };
          }
        }
      } catch (err) {
        this.circuitBreaker.recordFailure(parsed.teamId, nowMs);
        status = "DEGRADED";
        degraded = true;
        finalPayload = {
          ...basePayload,
          degradedReason:
            err instanceof Error ? err.message : "EDGE_TRANSPORT_ERROR",
        };
      }
    }

    const initialVersion = 1;
    const auditChecksum = computeAuditChecksum(
      {
        teamId: parsed.teamId,
        idempotencyKey: parsed.idempotencyKey,
        senderDomain: parsed.senderDomain,
        recipientEmail: parsed.recipientEmail,
        direction: parsed.direction,
        dkimSignature,
        enqueueMs,
        status,
        version: initialVersion,
        payloadJson: finalPayload,
      },
      this.signingSecret,
    );

    try {
      const record = await this.repository.create({
        teamId: parsed.teamId,
        idempotencyKey: parsed.idempotencyKey,
        senderDomain: parsed.senderDomain,
        recipientEmail: parsed.recipientEmail,
        direction: parsed.direction,
        dkimSignature,
        enqueueMs,
        status,
        version: initialVersion,
        auditChecksum,
        payloadJson: finalPayload,
        createdByUserId: actor.userId,
      });

      return {
        featureId: R35_F26_FEATURE_ID,
        record,
        deduplicated: false,
        degraded,
        event: this.buildEvent("DISPATCHED", record, degraded),
      };
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        const concurrentExisting = await this.repository.findByIdempotencyKey(
          parsed.teamId,
          parsed.idempotencyKey,
        );
        if (concurrentExisting) {
          const isDegraded = concurrentExisting.status === "DEGRADED";
          return {
            featureId: R35_F26_FEATURE_ID,
            record: concurrentExisting,
            deduplicated: true,
            degraded: isDegraded,
            event: this.buildEvent(
              "DEDUPLICATED",
              concurrentExisting,
              isDegraded,
            ),
          };
        }
      }
      throw err;
    }
  }

  async updateDeliveryStatus(
    actor: AuthenticatedTeamContext,
    rawInput: unknown,
  ): Promise<BrandedEmailUpdateResult> {
    const parsed = updateBrandedEmailStatusSchema.parse(rawInput);
    this.assertTenantIsolation(actor, parsed.teamId);
    this.enforceRateLimit(parsed.teamId);

    const existing = await this.repository.findById(parsed.teamId, parsed.id);
    if (!existing) {
      throw new BrandedEmailServiceError(
        404,
        "DELIVERY_NOT_FOUND",
        `Branded email delivery "${parsed.id}" was not found for team "${parsed.teamId}".`,
      );
    }

    if (existing.version !== parsed.expectedVersion) {
      throw new BrandedEmailServiceError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict: expected version ${parsed.expectedVersion}, actual version ${existing.version}.`,
        {
          expectedVersion: parsed.expectedVersion,
          actualVersion: existing.version,
        },
      );
    }

    const nextVersion = existing.version + 1;
    const nextEnqueueMs = parsed.enqueueMs ?? existing.enqueueMs;
    const nextPayloadJson = parsed.payloadJson
      ? { ...existing.payloadJson, ...parsed.payloadJson }
      : existing.payloadJson;

    const auditChecksum = computeAuditChecksum(
      {
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        senderDomain: existing.senderDomain,
        recipientEmail: existing.recipientEmail,
        direction: existing.direction,
        dkimSignature: existing.dkimSignature,
        enqueueMs: nextEnqueueMs,
        status: parsed.status,
        version: nextVersion,
        payloadJson: nextPayloadJson,
      },
      this.signingSecret,
    );

    const updated = await this.repository.updateWithOptimisticLock({
      teamId: parsed.teamId,
      id: parsed.id,
      expectedVersion: parsed.expectedVersion,
      nextVersion,
      status: parsed.status,
      enqueueMs: nextEnqueueMs,
      auditChecksum,
      payloadJson: nextPayloadJson,
    });

    if (!updated) {
      throw new BrandedEmailServiceError(
        409,
        "VERSION_CONFLICT",
        "Optimistic lock conflict: record was modified concurrently.",
        { expectedVersion: parsed.expectedVersion },
      );
    }

    return {
      featureId: R35_F26_FEATURE_ID,
      record: updated,
      event: this.buildEvent(
        "STATUS_UPDATED",
        updated,
        updated.status === "DEGRADED",
      ),
    };
  }

  async deleteDelivery(
    actor: AuthenticatedTeamContext,
    rawInput: unknown,
  ): Promise<BrandedEmailDeleteResult> {
    const parsed = deleteBrandedEmailSchema.parse(rawInput);
    this.assertTenantIsolation(actor, parsed.teamId);
    this.enforceRateLimit(parsed.teamId);

    const existing = await this.repository.findById(parsed.teamId, parsed.id);
    if (!existing) {
      throw new BrandedEmailServiceError(
        404,
        "DELIVERY_NOT_FOUND",
        `Branded email delivery "${parsed.id}" was not found for team "${parsed.teamId}".`,
      );
    }

    if (
      parsed.expectedVersion !== undefined &&
      existing.version !== parsed.expectedVersion
    ) {
      throw new BrandedEmailServiceError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict: expected version ${parsed.expectedVersion}, actual version ${existing.version}.`,
        {
          expectedVersion: parsed.expectedVersion,
          actualVersion: existing.version,
        },
      );
    }

    const deleted = await this.repository.deleteById(
      parsed.teamId,
      parsed.id,
      parsed.expectedVersion,
    );
    if (!deleted) {
      throw new BrandedEmailServiceError(
        409,
        "VERSION_CONFLICT",
        "Optimistic lock conflict: record could not be deleted.",
      );
    }

    return {
      featureId: R35_F26_FEATURE_ID,
      id: existing.id,
      teamId: existing.teamId,
      deleted: true,
      event: this.buildEvent(
        "DELETED",
        existing,
        existing.status === "DEGRADED",
      ),
    };
  }

  resetResilienceState(teamId?: string): void {
    this.circuitBreaker.reset(teamId);
    this.rateLimiter.reset(teamId);
  }
}

let defaultServiceInstance: BrandedEmailService | null = null;

export function getDefaultBrandedEmailService(): BrandedEmailService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = new BrandedEmailService();
  }
  return defaultServiceInstance;
}
