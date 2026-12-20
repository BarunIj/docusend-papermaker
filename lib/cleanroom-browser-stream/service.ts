import {
  type CloudEventEnvelope,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";
import { computeStreamAuditChecksum } from "./crypto";
import {
  type CleanroomBrowserStreamRepository,
  PrismaCleanroomBrowserStreamRepository,
} from "./repository";
import {
  BANDWIDTH_CONSTRAINED_KBPS_THRESHOLD,
  CLEANROOM_BROWSER_STREAM_EVENT_SOURCE,
  CLEANROOM_BROWSER_STREAM_EVENT_TYPE,
  CLEANROOM_BROWSER_STREAM_FEATURE_ID,
  type CleanroomBrowserStreamRecord,
  type CleanroomStreamAuditEventData,
  type CleanroomStreamCodec,
  type CleanroomStreamPayload,
  type CleanroomStreamStatus,
  type CreateCleanroomStreamInput,
  type DeleteCleanroomStreamInput,
  FRAME_LATENCY_SLA_MS,
  type UpdateCleanroomStreamInput,
} from "./types";

export class CleanroomStreamServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "CleanroomStreamServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

export interface StreamMutationResult {
  record: CleanroomBrowserStreamRecord;
  event: CloudEventEnvelope<CleanroomStreamAuditEventData>;
  idempotentReplay?: boolean;
}

export interface StreamDeleteResult {
  deleted: boolean;
  id: string;
  teamId: string;
  event: CloudEventEnvelope<CleanroomStreamAuditEventData>;
}

export interface CleanroomStreamServiceOptions {
  repository?: CleanroomBrowserStreamRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export function evaluateStreamPolicy(params: {
  requestedCodec: CleanroomStreamCodec;
  frameLatencyMs: number;
  bandwidthKbps: number;
  zeroClientCache: boolean;
  tileSizePx: number;
  requestedStatus?: CleanroomStreamStatus;
  notes?: string;
}): {
  effectiveCodec: CleanroomStreamCodec;
  effectiveStatus: CleanroomStreamStatus;
  payload: CleanroomStreamPayload;
} {
  if (!params.zeroClientCache) {
    throw new CleanroomStreamServiceError(
      400,
      "ZERO_CACHE_POLICY_VIOLATION",
      "Clean-room browser streaming requires zeroClientCache=true (pixel-streamed zero-trust enforcement).",
    );
  }

  const bandwidthConstrained =
    params.bandwidthKbps < BANDWIDTH_CONSTRAINED_KBPS_THRESHOLD;
  const adaptiveFallbackApplied =
    bandwidthConstrained && params.requestedCodec === "AV1";
  const effectiveCodec: CleanroomStreamCodec = adaptiveFallbackApplied
    ? "WEBP_TILE"
    : params.requestedCodec;

  const slaMet = params.frameLatencyMs < FRAME_LATENCY_SLA_MS;

  let effectiveStatus: CleanroomStreamStatus =
    params.requestedStatus ?? "STREAMING";
  if (effectiveStatus === "STREAMING" && !slaMet) {
    effectiveStatus = "DEGRADED";
  }

  const fallbackReason = adaptiveFallbackApplied
    ? `Bandwidth ${params.bandwidthKbps}kbps below ${BANDWIDTH_CONSTRAINED_KBPS_THRESHOLD}kbps threshold; switched AV1 -> WEBP_TILE.`
    : !slaMet
      ? `Frame latency ${params.frameLatencyMs}ms violates <${FRAME_LATENCY_SLA_MS}ms SLA.`
      : undefined;

  return {
    effectiveCodec,
    effectiveStatus,
    payload: {
      bandwidthKbps: params.bandwidthKbps,
      slaMet,
      adaptiveFallbackApplied,
      ...(fallbackReason ? { fallbackReason } : {}),
      tileSizePx: params.tileSizePx,
      clientCachePolicy: "NO_STORE_ZERO_CACHE",
      rawBytesExposed: false,
      ...(params.notes ? { notes: params.notes } : {}),
    },
  };
}

export class CleanroomBrowserStreamService {
  private readonly repository: CleanroomBrowserStreamRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: CleanroomStreamServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaCleanroomBrowserStreamRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private assertResilience(teamId: string): void {
    const rate = this.rateLimiter.consume(teamId);
    if (!rate.allowed) {
      throw new CleanroomStreamServiceError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team ${teamId}. Retry after ${rate.retryAfterSec}s.`,
        rate.retryAfterSec,
      );
    }

    if (this.circuitBreaker.isOpen(teamId)) {
      throw new CleanroomStreamServiceError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        `Clean-room stream circuit breaker is open for team ${teamId}.`,
      );
    }
  }

  private buildEvent(
    action: CleanroomStreamAuditEventData["action"],
    record: CleanroomBrowserStreamRecord,
    actorUserId: string,
  ): CloudEventEnvelope<CleanroomStreamAuditEventData> {
    const payload = record.payloadJson as Partial<CleanroomStreamPayload>;
    return createCloudEvent<CleanroomStreamAuditEventData>({
      type: CLEANROOM_BROWSER_STREAM_EVENT_TYPE,
      source: CLEANROOM_BROWSER_STREAM_EVENT_SOURCE,
      subject: `cleanroom-stream/${record.teamId}/${record.id}`,
      data: {
        featureId: CLEANROOM_BROWSER_STREAM_FEATURE_ID,
        action,
        streamId: record.id,
        teamId: record.teamId,
        dataroomId: record.dataroomId,
        codec: record.codec,
        frameLatencyMs: record.frameLatencyMs,
        zeroClientCache: record.zeroClientCache,
        slaMet: Boolean(
          payload.slaMet ?? record.frameLatencyMs < FRAME_LATENCY_SLA_MS,
        ),
        adaptiveFallbackApplied: Boolean(
          payload.adaptiveFallbackApplied ?? false,
        ),
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
        actorUserId,
      },
    });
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
      if (error instanceof CleanroomStreamServiceError) {
        if (error.httpStatus >= 500) {
          this.circuitBreaker.recordFailure(teamId);
        }
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId);
      throw error;
    }
  }

  async listStreams(
    teamId: string,
    dataroomId?: string,
  ): Promise<CleanroomBrowserStreamRecord[]> {
    this.assertResilience(teamId);
    return this.runWithCircuitBreaker(teamId, () =>
      this.repository.findByTeam(teamId, dataroomId),
    );
  }

  async createStream(
    input: CreateCleanroomStreamInput,
    actorUserId: string,
  ): Promise<StreamMutationResult> {
    this.assertResilience(input.teamId);

    const requestedCodec = input.codec ?? "AV1";
    const frameLatencyMs = input.frameLatencyMs ?? 45;
    const zeroClientCache = input.zeroClientCache ?? true;
    const bandwidthKbps = input.bandwidthKbps ?? 8_000;
    const tileSizePx = input.tileSizePx ?? 256;

    const evaluated = evaluateStreamPolicy({
      requestedCodec,
      frameLatencyMs,
      bandwidthKbps,
      zeroClientCache,
      tileSizePx,
      notes: input.notes,
    });

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findByTeamAndIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        return {
          record: existing,
          event: this.buildEvent("CREATED", existing, actorUserId),
          idempotentReplay: true,
        };
      }

      const auditChecksum = computeStreamAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          dataroomId: input.dataroomId,
          codec: evaluated.effectiveCodec,
          frameLatencyMs,
          zeroClientCache: true,
          status: evaluated.effectiveStatus,
          version: 1,
          createdByUserId: actorUserId,
        },
        this.signingSecret,
      );

      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        dataroomId: input.dataroomId,
        codec: evaluated.effectiveCodec,
        frameLatencyMs,
        zeroClientCache: true,
        status: evaluated.effectiveStatus,
        version: 1,
        auditChecksum,
        payloadJson: evaluated.payload as unknown as Record<string, unknown>,
        createdByUserId: actorUserId,
      });

      return {
        record: created,
        event: this.buildEvent("CREATED", created, actorUserId),
        idempotentReplay: false,
      };
    });
  }

  async updateStream(
    input: UpdateCleanroomStreamInput,
    actorUserId: string,
  ): Promise<StreamMutationResult> {
    this.assertResilience(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const current = await this.repository.findById(input.id, input.teamId);
      if (!current) {
        throw new CleanroomStreamServiceError(
          404,
          "STREAM_NOT_FOUND",
          "Clean-room browser stream not found for this team.",
        );
      }

      if (current.version !== input.expectedVersion) {
        throw new CleanroomStreamServiceError(
          409,
          "VERSION_CONFLICT",
          `Version conflict: expected ${input.expectedVersion}, current is ${current.version}.`,
        );
      }

      const prevPayload =
        current.payloadJson as Partial<CleanroomStreamPayload>;
      const requestedCodec = (input.codec ??
        current.codec) as CleanroomStreamCodec;
      const frameLatencyMs = input.frameLatencyMs ?? current.frameLatencyMs;
      const bandwidthKbps =
        input.bandwidthKbps ?? prevPayload.bandwidthKbps ?? 8_000;
      const tileSizePx = prevPayload.tileSizePx ?? 256;
      const requestedStatus = (input.status ??
        current.status) as CleanroomStreamStatus;

      const evaluated = evaluateStreamPolicy({
        requestedCodec,
        frameLatencyMs,
        bandwidthKbps,
        zeroClientCache: true,
        tileSizePx,
        requestedStatus,
        notes: input.notes ?? prevPayload.notes,
      });

      const nextVersion = current.version + 1;
      const auditChecksum = computeStreamAuditChecksum(
        {
          teamId: current.teamId,
          idempotencyKey: current.idempotencyKey,
          dataroomId: current.dataroomId,
          codec: evaluated.effectiveCodec,
          frameLatencyMs,
          zeroClientCache: true,
          status: evaluated.effectiveStatus,
          version: nextVersion,
          createdByUserId: current.createdByUserId,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateWithOptimisticLock({
        id: current.id,
        teamId: current.teamId,
        expectedVersion: input.expectedVersion,
        status: evaluated.effectiveStatus,
        codec: evaluated.effectiveCodec,
        frameLatencyMs,
        auditChecksum,
        payloadJson: evaluated.payload as unknown as Record<string, unknown>,
      });

      if (!updated) {
        throw new CleanroomStreamServiceError(
          409,
          "VERSION_CONFLICT",
          `Version conflict while updating stream ${current.id}.`,
        );
      }

      const action: CleanroomStreamAuditEventData["action"] =
        updated.status === "TERMINATED" ? "TERMINATED" : "UPDATED";

      return {
        record: updated,
        event: this.buildEvent(action, updated, actorUserId),
      };
    });
  }

  async deleteStream(
    input: DeleteCleanroomStreamInput,
    actorUserId: string,
  ): Promise<StreamDeleteResult> {
    this.assertResilience(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findById(input.id, input.teamId);
      if (!existing) {
        throw new CleanroomStreamServiceError(
          404,
          "STREAM_NOT_FOUND",
          "Clean-room browser stream not found for this team.",
        );
      }

      const deleted = await this.repository.deleteById(input.id, input.teamId);
      if (!deleted) {
        throw new CleanroomStreamServiceError(
          404,
          "STREAM_NOT_FOUND",
          "Clean-room browser stream not found for this team.",
        );
      }

      return {
        deleted: true,
        id: existing.id,
        teamId: existing.teamId,
        event: this.buildEvent("DELETED", existing, actorUserId),
      };
    });
  }
}
