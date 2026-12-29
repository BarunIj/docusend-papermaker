import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";
import { computeSessionAuditChecksum } from "./crypto";
import {
  PrismaVoiceMultimodalRepository,
  type VoiceMultimodalRepository,
} from "./repository";
import {
  VOICE_MULTIMODAL_EVENT_SOURCE,
  VOICE_MULTIMODAL_EVENT_TYPE,
  VOICE_MULTIMODAL_FEATURE_ID,
  VOICE_MULTIMODAL_TTFA_SLA_MS,
  VoiceMultimodalServiceError,
  type AudioCodec,
  type AudioMediaSessionRecord,
  type AudioSessionStatus,
  type CreateAudioMediaSessionInput,
  type ListAudioMediaSessionsFilter,
  type TtfaSlaEvaluation,
  type UpdateAudioMediaSessionInput,
  type VadEndpointEvaluation,
  type VoiceMultimodalEventData,
  type VoiceMultimodalOperationResult,
} from "./types";

const DEFAULT_SILENCE_TIMEOUT_MS = 650;
const DEFAULT_ENERGY_THRESHOLD_DB = -38;

export function evaluateTtfaSla(
  ttfaMs: number,
  requestedStatus: AudioSessionStatus,
): TtfaSlaEvaluation {
  const withinSla = ttfaMs < VOICE_MULTIMODAL_TTFA_SLA_MS;
  const effectiveStatus: AudioSessionStatus =
    !withinSla && requestedStatus === "ACTIVE" ? "DEGRADED" : requestedStatus;

  return {
    ttfaMs,
    slaThresholdMs: VOICE_MULTIMODAL_TTFA_SLA_MS,
    withinSla,
    effectiveStatus,
  };
}

export function evaluateVadEndpointing(
  vadEnabled: boolean,
  payloadJson: Record<string, unknown>,
): VadEndpointEvaluation {
  const rawVad =
    payloadJson.vadConfig &&
    typeof payloadJson.vadConfig === "object" &&
    !Array.isArray(payloadJson.vadConfig)
      ? (payloadJson.vadConfig as Record<string, unknown>)
      : {};

  const silenceTimeoutMs =
    typeof rawVad.silenceTimeoutMs === "number" &&
    Number.isFinite(rawVad.silenceTimeoutMs)
      ? rawVad.silenceTimeoutMs
      : DEFAULT_SILENCE_TIMEOUT_MS;

  const energyThresholdDb =
    typeof rawVad.energyThresholdDb === "number" &&
    Number.isFinite(rawVad.energyThresholdDb)
      ? rawVad.energyThresholdDb
      : DEFAULT_ENERGY_THRESHOLD_DB;

  const bargeInEnabled =
    typeof rawVad.bargeInEnabled === "boolean" ? rawVad.bargeInEnabled : true;

  if (!vadEnabled) {
    return {
      vadEnabled: false,
      endpointDetected: false,
      silenceTimeoutMs,
      energyThresholdDb,
      bargeInEnabled,
      recommendedAction: "MANUAL_PUSH_TO_TALK",
    };
  }

  const userInterrupting = payloadJson.userInterrupting === true;
  if (bargeInEnabled && userInterrupting) {
    return {
      vadEnabled: true,
      endpointDetected: true,
      silenceTimeoutMs,
      energyThresholdDb,
      bargeInEnabled,
      recommendedAction: "BARGE_IN_INTERRUPT",
    };
  }

  const observedSilenceMs =
    typeof payloadJson.observedSilenceMs === "number" &&
    Number.isFinite(payloadJson.observedSilenceMs)
      ? payloadJson.observedSilenceMs
      : 0;

  const speechEnergyDb =
    typeof payloadJson.speechEnergyDb === "number" &&
    Number.isFinite(payloadJson.speechEnergyDb)
      ? payloadJson.speechEnergyDb
      : null;

  const silenceExceeded = observedSilenceMs >= silenceTimeoutMs;
  const energyBelowFloor =
    speechEnergyDb !== null && speechEnergyDb < energyThresholdDb;

  if (silenceExceeded || energyBelowFloor) {
    return {
      vadEnabled: true,
      endpointDetected: true,
      silenceTimeoutMs,
      energyThresholdDb,
      bargeInEnabled,
      recommendedAction: "FINALIZE_UTTERANCE",
    };
  }

  return {
    vadEnabled: true,
    endpointDetected: false,
    silenceTimeoutMs,
    energyThresholdDb,
    bargeInEnabled,
    recommendedAction: "CONTINUE",
  };
}

export interface VoiceMultimodalServiceOptions {
  repository?: VoiceMultimodalRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
}

export class VoiceMultimodalService {
  private readonly repository: VoiceMultimodalRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => number;

  constructor(options: VoiceMultimodalServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaVoiceMultimodalRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.now = options.now ?? (() => Date.now());
  }

  private enforceTenantResilience(teamId: string): void {
    const nowMs = this.now();

    const rate = this.rateLimiter.consume(teamId, 1, nowMs);
    if (!rate.allowed) {
      throw new VoiceMultimodalServiceError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}. Retry after ${rate.retryAfterSec}s.`,
        rate.retryAfterSec,
      );
    }

    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new VoiceMultimodalServiceError(
        503,
        "CIRCUIT_OPEN",
        `Voice multimodal circuit breaker is open for team ${teamId}.`,
      );
    }
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof VoiceMultimodalServiceError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw error;
    }
  }

  private buildCloudEvent(
    action: "created" | "updated" | "deleted",
    session: AudioMediaSessionRecord,
    actorUserId: string,
    withinSla: boolean,
  ): CloudEventEnvelope<VoiceMultimodalEventData> {
    return createCloudEvent<VoiceMultimodalEventData>({
      type: VOICE_MULTIMODAL_EVENT_TYPE,
      source: VOICE_MULTIMODAL_EVENT_SOURCE,
      subject: `team/${session.teamId}/audio-media-session/${session.id}`,
      data: {
        featureId: VOICE_MULTIMODAL_FEATURE_ID,
        action,
        sessionId: session.id,
        teamId: session.teamId,
        locale: session.locale,
        voiceProfile: session.voiceProfile,
        codec: session.codec,
        ttfaMs: session.ttfaMs,
        vadEnabled: session.vadEnabled,
        status: session.status,
        version: session.version,
        withinSla,
        auditChecksum: session.auditChecksum,
        actorUserId,
      },
    });
  }

  async listSessions(filter: ListAudioMediaSessionsFilter): Promise<{
    sessions: AudioMediaSessionRecord[];
    slaThresholdMs: number;
  }> {
    this.enforceTenantResilience(filter.teamId);
    const sessions = await this.runWithCircuitBreaker(filter.teamId, () =>
      this.repository.list(filter),
    );
    return {
      sessions,
      slaThresholdMs: VOICE_MULTIMODAL_TTFA_SLA_MS,
    };
  }

  async getSession(
    teamId: string,
    id: string,
  ): Promise<AudioMediaSessionRecord> {
    this.enforceTenantResilience(teamId);
    const session = await this.runWithCircuitBreaker(teamId, () =>
      this.repository.findById(teamId, id),
    );
    if (!session || session.teamId !== teamId) {
      throw new VoiceMultimodalServiceError(
        404,
        "SESSION_NOT_FOUND",
        `Audio media session "${id}" was not found for team "${teamId}".`,
      );
    }
    return session;
  }

  async createSession(
    input: CreateAudioMediaSessionInput,
  ): Promise<VoiceMultimodalOperationResult> {
    this.enforceTenantResilience(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        if (existing.teamId !== input.teamId) {
          throw new VoiceMultimodalServiceError(
            403,
            "TENANT_MISMATCH",
            "Cross-tenant access denied.",
          );
        }
        const existingSla = evaluateTtfaSla(existing.ttfaMs, existing.status);
        const existingVad = evaluateVadEndpointing(
          existing.vadEnabled,
          existing.payloadJson,
        );
        return {
          session: existing,
          idempotentReplay: true,
          sla: existingSla,
          vad: existingVad,
          event: this.buildCloudEvent(
            "created",
            existing,
            input.createdByUserId,
            existingSla.withinSla,
          ),
        };
      }

      const locale = input.locale ?? "en-US";
      const voiceProfile = input.voiceProfile ?? "narrator_neutral";
      const codec: AudioCodec = input.codec ?? "OPUS";
      const ttfaMs = input.ttfaMs ?? 140;
      const vadEnabled = input.vadEnabled ?? true;
      const requestedStatus: AudioSessionStatus = input.status ?? "ACTIVE";
      const rawPayload = input.payloadJson ?? {};

      const sla = evaluateTtfaSla(ttfaMs, requestedStatus);
      const vad = evaluateVadEndpointing(vadEnabled, rawPayload);

      const enrichedPayload: Record<string, unknown> = {
        ...rawPayload,
        sla: {
          ttfaMs: sla.ttfaMs,
          thresholdMs: sla.slaThresholdMs,
          withinSla: sla.withinSla,
        },
        vad: {
          endpointDetected: vad.endpointDetected,
          recommendedAction: vad.recommendedAction,
          silenceTimeoutMs: vad.silenceTimeoutMs,
          energyThresholdDb: vad.energyThresholdDb,
          bargeInEnabled: vad.bargeInEnabled,
        },
      };

      const version = 1;
      const auditChecksum = computeSessionAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          locale,
          voiceProfile,
          codec,
          ttfaMs,
          vadEnabled,
          status: sla.effectiveStatus,
          version,
          payloadJson: enrichedPayload,
          createdByUserId: input.createdByUserId,
        },
        this.signingSecret,
      );

      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        locale,
        voiceProfile,
        codec,
        ttfaMs,
        vadEnabled,
        status: sla.effectiveStatus,
        version,
        auditChecksum,
        payloadJson: enrichedPayload,
        createdByUserId: input.createdByUserId,
      });

      return {
        session: created,
        idempotentReplay: false,
        sla,
        vad,
        event: this.buildCloudEvent(
          "created",
          created,
          input.createdByUserId,
          sla.withinSla,
        ),
      };
    });
  }

  async updateSession(
    input: UpdateAudioMediaSessionInput,
  ): Promise<VoiceMultimodalOperationResult> {
    this.enforceTenantResilience(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing || existing.teamId !== input.teamId) {
        throw new VoiceMultimodalServiceError(
          404,
          "SESSION_NOT_FOUND",
          `Audio media session "${input.id}" was not found for team "${input.teamId}".`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new VoiceMultimodalServiceError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, found ${existing.version}.`,
        );
      }

      const nextLocale = input.locale ?? existing.locale;
      const nextVoiceProfile = input.voiceProfile ?? existing.voiceProfile;
      const nextCodec = input.codec ?? existing.codec;
      const nextTtfaMs = input.ttfaMs ?? existing.ttfaMs;
      const nextVadEnabled = input.vadEnabled ?? existing.vadEnabled;
      const requestedStatus = input.status ?? existing.status;
      const mergedPayload: Record<string, unknown> = input.payloadJson
        ? { ...existing.payloadJson, ...input.payloadJson }
        : { ...existing.payloadJson };

      const sla = evaluateTtfaSla(nextTtfaMs, requestedStatus);
      const vad = evaluateVadEndpointing(nextVadEnabled, mergedPayload);

      const enrichedPayload: Record<string, unknown> = {
        ...mergedPayload,
        sla: {
          ttfaMs: sla.ttfaMs,
          thresholdMs: sla.slaThresholdMs,
          withinSla: sla.withinSla,
        },
        vad: {
          endpointDetected: vad.endpointDetected,
          recommendedAction: vad.recommendedAction,
          silenceTimeoutMs: vad.silenceTimeoutMs,
          energyThresholdDb: vad.energyThresholdDb,
          bargeInEnabled: vad.bargeInEnabled,
        },
      };

      const nextVersion = existing.version + 1;
      const auditChecksum = computeSessionAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          locale: nextLocale,
          voiceProfile: nextVoiceProfile,
          codec: nextCodec,
          ttfaMs: nextTtfaMs,
          vadEnabled: nextVadEnabled,
          status: sla.effectiveStatus,
          version: nextVersion,
          payloadJson: enrichedPayload,
          createdByUserId: existing.createdByUserId,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateOptimistic({
        teamId: input.teamId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        data: {
          locale: nextLocale,
          voiceProfile: nextVoiceProfile,
          codec: nextCodec,
          ttfaMs: nextTtfaMs,
          vadEnabled: nextVadEnabled,
          status: sla.effectiveStatus,
          payloadJson: enrichedPayload,
          auditChecksum,
        },
      });

      if (!updated) {
        throw new VoiceMultimodalServiceError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict while updating session "${input.id}".`,
        );
      }

      return {
        session: updated,
        idempotentReplay: false,
        sla,
        vad,
        event: this.buildCloudEvent(
          "updated",
          updated,
          input.actorUserId,
          sla.withinSla,
        ),
      };
    });
  }

  async deleteSession(
    teamId: string,
    id: string,
    actorUserId: string,
  ): Promise<{
    deleted: true;
    id: string;
    event: CloudEventEnvelope<VoiceMultimodalEventData>;
  }> {
    this.enforceTenantResilience(teamId);

    return this.runWithCircuitBreaker(teamId, async () => {
      const existing = await this.repository.findById(teamId, id);
      if (!existing || existing.teamId !== teamId) {
        throw new VoiceMultimodalServiceError(
          404,
          "SESSION_NOT_FOUND",
          `Audio media session "${id}" was not found for team "${teamId}".`,
        );
      }

      const removed = await this.repository.delete(teamId, id);
      if (!removed) {
        throw new VoiceMultimodalServiceError(
          404,
          "SESSION_NOT_FOUND",
          `Audio media session "${id}" could not be deleted.`,
        );
      }

      const sla = evaluateTtfaSla(existing.ttfaMs, existing.status);
      return {
        deleted: true,
        id,
        event: this.buildCloudEvent(
          "deleted",
          existing,
          actorUserId,
          sla.withinSla,
        ),
      };
    });
  }
}
