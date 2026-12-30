import { createHash, randomUUID } from "node:crypto";

import {
  type CloudEventEnvelope,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import { signTelemetryChecksum } from "./crypto";
import type { TelemetrySloRepository } from "./repository";
import {
  TelemetrySloError,
  type TelemetrySloWindowRecord,
  type TelemetryTraceSample,
} from "./types";

export const TELEMETRY_SLO_EVENT_TYPE =
  "com.signet.r35.r07_telemetry_error_usage_metering_hook.v1";

export function adaptiveHeadTailSample(
  traces: TelemetryTraceSample[],
  headSampleRate: number,
  highLatencyThresholdMs: number,
): {
  sampled: TelemetryTraceSample[];
  errorCount: number;
  highLatencyCount: number;
  p95LatencyMs: number;
} {
  const sampled: TelemetryTraceSample[] = [];
  let errorCount = 0;
  let highLatencyCount = 0;
  const latencies: number[] = [];

  for (const trace of traces) {
    latencies.push(trace.latencyMs);
    const isHighLatency = trace.latencyMs >= highLatencyThresholdMs;
    if (trace.isError) errorCount += 1;
    if (isHighLatency) highLatencyCount += 1;

    // Match the live collector. A multi-unit operation always retains its trace.
    if (
      trace.isError ||
      isHighLatency ||
      (trace.units ?? 0) > 1 ||
      headSampleRate === 1
    ) {
      sampled.push(trace);
      continue;
    }

    if (headSampleRate === 0) continue;
    // Deterministic head sampling via SHA-256 hash bucket
    const bucketHex = createHash("sha256")
      .update(trace.traceId, "utf8")
      .digest("hex")
      .slice(0, 8);
    const ratio = parseInt(bucketHex, 16) / 0x100000000;
    if (ratio < headSampleRate) {
      sampled.push(trace);
    }
  }

  latencies.sort((a, b) => a - b);
  const p95Idx = Math.min(
    latencies.length - 1,
    Math.ceil(latencies.length * 0.95) - 1,
  );
  return {
    sampled,
    errorCount,
    highLatencyCount,
    p95LatencyMs: latencies[p95Idx] ?? 0,
  };
}

export interface IngestTelemetryInput {
  teamId: string;
  actorUserId: string;
  serviceName: string;
  windowMinutes: number;
  sloTargetPct: number;
  headSampleRate: number;
  highLatencyThresholdMs: number;
  idempotencyKey?: string;
  traces: TelemetryTraceSample[];
  simulateProviderFailure?: boolean;
}

export class TelemetrySloService {
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;

  constructor(
    private readonly repository: TelemetrySloRepository,
    options?: {
      circuitBreaker?: TenantSlidingWindowCircuitBreaker;
      rateLimiter?: TenantTokenBucketRateLimiter;
    },
  ) {
    this.circuitBreaker =
      options?.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options?.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
  }

  async ingestWindow(input: IngestTelemetryInput): Promise<{
    record: TelemetrySloWindowRecord;
    idempotentReplay: boolean;
    cloudEvent: CloudEventEnvelope;
  }> {
    const rate = this.rateLimiter.consume(input.teamId);
    if (!rate.allowed) {
      throw new TelemetrySloError(
        429,
        "RATE_LIMIT_EXCEEDED",
        "Telemetry rate limit exceeded for tenant.",
        { teamId: input.teamId },
        rate.retryAfterSec,
      );
    }

    if (this.circuitBreaker.isOpen(input.teamId)) {
      throw new TelemetrySloError(
        503,
        "TELEMETRY_CIRCUIT_OPEN",
        "Telemetry collector circuit breaker is open for tenant.",
        { teamId: input.teamId },
      );
    }

    if (input.simulateProviderFailure) {
      this.circuitBreaker.recordFailure(input.teamId);
      throw new TelemetrySloError(
        503,
        "OWN14_PROVIDER_UNAVAILABLE",
        "Upstream OTel collector unavailable.",
        { teamId: input.teamId },
      );
    }
    this.circuitBreaker.recordSuccess(input.teamId);

    const idempotencyKey = input.idempotencyKey ?? `slo_${randomUUID()}`;
    const existing = await this.repository.findByIdempotencyKey(
      input.teamId,
      idempotencyKey,
    );
    if (existing) {
      return {
        record: existing,
        idempotentReplay: true,
        cloudEvent: createCloudEvent({
          type: TELEMETRY_SLO_EVENT_TYPE,
          source: `/teams/${input.teamId}/telemetry-slo`,
          subject: existing.id,
          data: {
            windowId: existing.id,
            teamId: existing.teamId,
            status: existing.status,
            idempotentReplay: true,
          },
        }),
      };
    }

    const stats = adaptiveHeadTailSample(
      input.traces,
      input.headSampleRate,
      input.highLatencyThresholdMs,
    );
    const total = input.traces.length;
    const errorRatePct = (stats.errorCount / total) * 100;
    const allowedErrorPct = Math.max(0.0001, 100 - input.sloTargetPct);
    const remainingBudgetPct = Number(
      Math.max(0, 100 - (errorRatePct / allowedErrorPct) * 100).toFixed(2),
    );
    const status =
      remainingBudgetPct <= 0
        ? "SLO_BREACHED"
        : remainingBudgetPct < 25
          ? "BUDGET_WARNING"
          : "HEALTHY";

    const payloadJson: Record<string, unknown> = {
      serviceName: input.serviceName,
      windowMinutes: input.windowMinutes,
      sampledTraceIds: stats.sampled.map((t) => t.traceId),
      headSampleRate: input.headSampleRate,
      highLatencyThresholdMs: input.highLatencyThresholdMs,
      errorRatePct: Number(errorRatePct.toFixed(3)),
    };

    const auditChecksum = signTelemetryChecksum({
      teamId: input.teamId,
      idempotencyKey,
      serviceName: input.serviceName,
      totalTraces: total,
      sampledTraces: stats.sampled.length,
      errorTraces: stats.errorCount,
      errorBudgetPct: remainingBudgetPct,
      status,
    });

    const record = await this.repository.create({
      teamId: input.teamId,
      idempotencyKey,
      serviceName: input.serviceName,
      windowMinutes: input.windowMinutes,
      totalTraces: total,
      sampledTraces: stats.sampled.length,
      errorTraces: stats.errorCount,
      highLatencyCnt: stats.highLatencyCount,
      p95LatencyMs: stats.p95LatencyMs,
      sloTargetPct: input.sloTargetPct,
      errorBudgetPct: remainingBudgetPct,
      status,
      auditChecksum,
      payloadJson,
      createdByUserId: input.actorUserId,
    });

    return {
      record,
      idempotentReplay: false,
      cloudEvent: createCloudEvent({
        type: TELEMETRY_SLO_EVENT_TYPE,
        source: `/teams/${input.teamId}/telemetry-slo`,
        subject: record.id,
        data: {
          windowId: record.id,
          teamId: record.teamId,
          serviceName: record.serviceName,
          status: record.status,
          errorBudgetPct: record.errorBudgetPct,
          p95LatencyMs: record.p95LatencyMs,
        },
      }),
    };
  }

  async listWindows(params: {
    teamId: string;
    serviceName?: string;
    limit: number;
  }): Promise<TelemetrySloWindowRecord[]> {
    return this.repository.list(params);
  }

  async updateWindow(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    status: string;
    operatorNote?: string;
  }): Promise<{
    record: TelemetrySloWindowRecord;
    cloudEvent: CloudEventEnvelope;
  }> {
    const existing = await this.repository.findById(params.teamId, params.id);
    if (!existing) {
      throw new TelemetrySloError(
        404,
        "NOT_FOUND",
        "Telemetry SLO window not found.",
      );
    }
    const payloadJson: Record<string, unknown> = {
      ...(existing.payloadJson ?? {}),
      status: params.status,
      ...(params.operatorNote ? { operatorNote: params.operatorNote } : {}),
    };
    const auditChecksum = signTelemetryChecksum({
      teamId: params.teamId,
      id: params.id,
      version: params.expectedVersion + 1,
      status: params.status,
    });
    const updated = await this.repository.updateOptimistic({
      teamId: params.teamId,
      id: params.id,
      expectedVersion: params.expectedVersion,
      status: params.status,
      auditChecksum,
      payloadJson,
    });
    if (!updated) {
      throw new TelemetrySloError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        "Version conflict updating telemetry SLO window.",
      );
    }
    return {
      record: updated,
      cloudEvent: createCloudEvent({
        type: TELEMETRY_SLO_EVENT_TYPE,
        source: `/teams/${params.teamId}/telemetry-slo`,
        subject: updated.id,
        data: {
          windowId: updated.id,
          teamId: updated.teamId,
          status: updated.status,
          version: updated.version,
        },
      }),
    };
  }

  async deleteWindow(teamId: string, id: string): Promise<void> {
    const deleted = await this.repository.deleteById(teamId, id);
    if (!deleted) {
      throw new TelemetrySloError(
        404,
        "NOT_FOUND",
        "Telemetry SLO window not found.",
      );
    }
  }
}
