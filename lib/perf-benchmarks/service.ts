import { randomUUID } from "node:crypto";
import { signPerfChecksum } from "./crypto";
import type { PerfBenchmarksRepository } from "./repository";
import type {
  CreatePerfBenchmarkInput,
  PatchPerfBenchmarkInput,
} from "./schema";
import {
  PerfBenchmarkError,
  type PerfBenchmarkCloudEvent,
  type PerfBenchmarkRunRecord,
} from "./types";

const EVENT_TYPE =
  "com.signet.r35.edge_caching_streaming_latency_optimization.v1" as const;
const EVENT_SOURCE = "/api/v2/docusend_papermaker/perf-benchmarks";
const BREAKER_FAILURE_THRESHOLD = 5;
const BREAKER_WINDOW_MS = 30_000;
const RATE_LIMIT_CAPACITY = 60;
const RATE_LIMIT_REFILL_PER_MS = 60 / 60_000;

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export function computeLatencyReductionPct(
  baselineP95Ms: number,
  optimizedP95Ms: number,
): number {
  if (baselineP95Ms <= 0) return 0;
  const pct = ((baselineP95Ms - optimizedP95Ms) / baselineP95Ms) * 100;
  return Math.round(pct * 100) / 100;
}

export class PerfBenchmarksService {
  private readonly repo: PerfBenchmarksRepository;
  private readonly secretOverride?: string;
  private readonly failureWindows = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly inflightReads = new Map<
    string,
    Promise<PerfBenchmarkRunRecord[]>
  >();
  private readonly rateLimitCapacity: number;

  constructor(
    repo: PerfBenchmarksRepository,
    options?: { secretOverride?: string; rateLimitCapacity?: number },
  ) {
    this.repo = repo;
    this.secretOverride = options?.secretOverride;
    this.rateLimitCapacity = options?.rateLimitCapacity ?? RATE_LIMIT_CAPACITY;
  }

  private now(): number {
    return Date.now();
  }

  private enforceRateLimit(teamId: string): void {
    const now = this.now();
    const existing = this.buckets.get(teamId) ?? {
      tokens: this.rateLimitCapacity,
      lastRefillMs: now,
    };
    const elapsed = Math.max(0, now - existing.lastRefillMs);
    const refilled = Math.min(
      this.rateLimitCapacity,
      existing.tokens + elapsed * RATE_LIMIT_REFILL_PER_MS,
    );
    if (refilled < 1) {
      this.buckets.set(teamId, { tokens: refilled, lastRefillMs: now });
      throw new PerfBenchmarkError(
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}`,
        429,
      );
    }
    this.buckets.set(teamId, { tokens: refilled - 1, lastRefillMs: now });
  }

  private assertCircuitClosed(teamId: string): void {
    const now = this.now();
    const recent = (this.failureWindows.get(teamId) ?? []).filter(
      (ts) => now - ts <= BREAKER_WINDOW_MS,
    );
    this.failureWindows.set(teamId, recent);
    if (recent.length >= BREAKER_FAILURE_THRESHOLD) {
      this.degradedTenants.add(teamId);
      throw new PerfBenchmarkError(
        "CIRCUIT_OPEN",
        `Circuit breaker open for team ${teamId}`,
        503,
      );
    }
    this.degradedTenants.delete(teamId);
  }

  private recordFailure(teamId: string): void {
    const now = this.now();
    const recent = (this.failureWindows.get(teamId) ?? []).filter(
      (ts) => now - ts <= BREAKER_WINDOW_MS,
    );
    recent.push(now);
    this.failureWindows.set(teamId, recent);
    if (recent.length >= BREAKER_FAILURE_THRESHOLD) {
      this.degradedTenants.add(teamId);
    }
  }

  isDegraded(teamId: string): boolean {
    return this.degradedTenants.has(teamId);
  }

  buildCloudEvent(
    record: PerfBenchmarkRunRecord,
    action: string,
  ): PerfBenchmarkCloudEvent<Record<string, unknown>> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject: `teams/${record.teamId}/perf-benchmarks/${record.id}`,
      data: {
        action,
        id: record.id,
        teamId: record.teamId,
        routeKey: record.routeKey,
        cacheStrategy: record.cacheStrategy,
        reductionPct: record.reductionPct,
        meetsSla40Pct: record.reductionPct >= 40,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    };
  }

  /**
   * Request coalescing (singleflight) for concurrent identical tenant reads.
   */
  async listRuns(params: {
    teamId: string;
    routeKey?: string;
    limit: number;
  }): Promise<{
    items: PerfBenchmarkRunRecord[];
    degraded: boolean;
    coalesced: boolean;
  }> {
    this.enforceRateLimit(params.teamId);
    this.assertCircuitClosed(params.teamId);

    const key = `${params.teamId}:${params.routeKey ?? "*"}:${params.limit}`;
    const inflight = this.inflightReads.get(key);
    if (inflight) {
      const items = await inflight;
      return {
        items,
        degraded: this.isDegraded(params.teamId),
        coalesced: true,
      };
    }

    const promise = this.repo.list(params);
    this.inflightReads.set(key, promise);
    try {
      const items = await promise;
      return {
        items,
        degraded: this.isDegraded(params.teamId),
        coalesced: false,
      };
    } catch (err) {
      this.recordFailure(params.teamId);
      throw err;
    } finally {
      this.inflightReads.delete(key);
    }
  }

  async createRun(
    input: CreatePerfBenchmarkInput,
    actorUserId: string,
  ): Promise<{
    record: PerfBenchmarkRunRecord;
    idempotentReplay: boolean;
    event: PerfBenchmarkCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);
    try {
      const existing = await this.repo.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        return {
          record: existing,
          idempotentReplay: true,
          event: this.buildCloudEvent(existing, "perf_benchmark.replayed"),
        };
      }

      const reductionPct = computeLatencyReductionPct(
        input.baselineP95Ms,
        input.optimizedP95Ms,
      );
      const status = reductionPct >= 40 ? "VERIFIED" : "ACTIVE";
      const payloadJson: Record<string, unknown> = {
        routeKey: input.routeKey,
        cacheStrategy: input.cacheStrategy,
        baselineP95Ms: input.baselineP95Ms,
        optimizedP95Ms: input.optimizedP95Ms,
        reductionPct,
        cacheHitRatio: input.cacheHitRatio,
        meetsSla40Pct: reductionPct >= 40,
        metadata: input.metadata ?? {},
      };
      const auditChecksum = signPerfChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          status,
          payloadJson,
        },
        this.secretOverride,
      );

      const record = await this.repo.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        routeKey: input.routeKey,
        cacheStrategy: input.cacheStrategy,
        baselineP95Ms: input.baselineP95Ms,
        optimizedP95Ms: input.optimizedP95Ms,
        reductionPct,
        cacheHitRatio: input.cacheHitRatio,
        status,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record,
        idempotentReplay: false,
        event: this.buildCloudEvent(record, "perf_benchmark.created"),
      };
    } catch (err) {
      this.recordFailure(input.teamId);
      throw err;
    }
  }

  async updateRun(input: PatchPerfBenchmarkInput): Promise<{
    record: PerfBenchmarkRunRecord;
    event: PerfBenchmarkCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);
    const current = await this.repo.findById(input.teamId, input.id);
    if (!current) {
      throw new PerfBenchmarkError("NOT_FOUND", "Benchmark run not found", 404);
    }
    if (current.version !== input.expectedVersion) {
      throw new PerfBenchmarkError(
        "VERSION_CONFLICT",
        `Expected version ${input.expectedVersion}, found ${current.version}`,
        409,
      );
    }

    const optimizedP95Ms = input.optimizedP95Ms ?? current.optimizedP95Ms;
    const cacheHitRatio = input.cacheHitRatio ?? current.cacheHitRatio;
    const reductionPct = computeLatencyReductionPct(
      current.baselineP95Ms,
      optimizedP95Ms,
    );
    const basePayload =
      current.payloadJson && typeof current.payloadJson === "object"
        ? (current.payloadJson as Record<string, unknown>)
        : {};
    const payloadJson: Record<string, unknown> = {
      ...basePayload,
      optimizedP95Ms,
      reductionPct,
      cacheHitRatio,
      meetsSla40Pct: reductionPct >= 40,
    };
    const auditChecksum = signPerfChecksum(
      {
        teamId: input.teamId,
        id: input.id,
        status: input.status,
        version: input.expectedVersion + 1,
        payloadJson,
      },
      this.secretOverride,
    );

    const updated = await this.repo.updateOptimistic({
      teamId: input.teamId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status: input.status,
      optimizedP95Ms,
      reductionPct,
      cacheHitRatio,
      auditChecksum,
      payloadJson,
    });
    if (!updated) {
      throw new PerfBenchmarkError(
        "VERSION_CONFLICT",
        "Concurrent update detected",
        409,
      );
    }

    return {
      record: updated,
      event: this.buildCloudEvent(updated, "perf_benchmark.updated"),
    };
  }

  async deleteRun(teamId: string, id: string): Promise<{ deleted: boolean }> {
    this.enforceRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    const deleted = await this.repo.deleteById(teamId, id);
    if (!deleted) {
      throw new PerfBenchmarkError("NOT_FOUND", "Benchmark run not found", 404);
    }
    return { deleted: true };
  }
}
