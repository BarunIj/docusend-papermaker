import { randomUUID } from "node:crypto";
import { signPlatformBindingChecksum } from "./crypto";
import type { PlatformIntegrationRepository } from "./repository";
import type {
  CreatePlatformBindingInput,
  PatchPlatformBindingInput,
} from "./schema";
import {
  PlatformIntegrationError,
  type PlatformIntegrationBindingRecord,
  type PlatformIntegrationCloudEvent,
} from "./types";

const EVENT_TYPE =
  "com.signet.r35.final_platform_integration_p2_signet_document_cl.v1" as const;
const EVENT_SOURCE = "/api/v2/docusend_papermaker/platform-integration";
const BREAKER_FAILURE_THRESHOLD = 5;
const BREAKER_WINDOW_MS = 30_000;
const RATE_LIMIT_CAPACITY = 60;
const RATE_LIMIT_REFILL_PER_MS = 60 / 60_000;

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export class PlatformIntegrationService {
  private readonly repo: PlatformIntegrationRepository;
  private readonly secretOverride?: string;
  private readonly failureWindows = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly rateLimitCapacity: number;

  constructor(
    repo: PlatformIntegrationRepository,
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
      throw new PlatformIntegrationError(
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
      throw new PlatformIntegrationError(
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
    record: PlatformIntegrationBindingRecord,
    action: string,
  ): PlatformIntegrationCloudEvent<Record<string, unknown>> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject: `teams/${record.teamId}/platform-integration/${record.id}`,
      data: {
        action,
        id: record.id,
        teamId: record.teamId,
        platformId: record.platformId,
        bindingStatus: record.bindingStatus,
        meetsHopSla25Ms: record.hopOverheadMs < 25,
        standaloneIndependent: true,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    };
  }

  async listBindings(params: {
    teamId: string;
    platformId?: string;
    limit: number;
  }): Promise<{
    items: PlatformIntegrationBindingRecord[];
    degraded: boolean;
  }> {
    this.enforceRateLimit(params.teamId);
    this.assertCircuitClosed(params.teamId);
    try {
      const items = await this.repo.list(params);
      return { items, degraded: this.isDegraded(params.teamId) };
    } catch (err) {
      this.recordFailure(params.teamId);
      throw err;
    }
  }

  async createBinding(
    input: CreatePlatformBindingInput,
    actorUserId: string,
  ): Promise<{
    record: PlatformIntegrationBindingRecord;
    idempotentReplay: boolean;
    event: PlatformIntegrationCloudEvent<Record<string, unknown>>;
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
          event: this.buildCloudEvent(
            existing,
            "platform_integration.replayed",
          ),
        };
      }

      // Graceful standalone fallback if peer platform is unreachable or slow (>500ms)
      const bindingStatus =
        input.peerReachable && input.hopOverheadMs <= 500
          ? "CONNECTED"
          : "STANDALONE_FALLBACK";

      const payloadJson: Record<string, unknown> = {
        platformId: input.platformId,
        workflowRepos: input.workflowRepos,
        peerReachable: input.peerReachable,
        hopOverheadMs: input.hopOverheadMs,
        meetsHopSla25Ms: input.hopOverheadMs < 25,
        standaloneIndependent: true,
        metadata: input.metadata ?? {},
      };
      const auditChecksum = signPlatformBindingChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          platformId: input.platformId,
          bindingStatus,
          payloadJson,
        },
        this.secretOverride,
      );

      const record = await this.repo.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        platformId: input.platformId,
        bindingStatus,
        zedToken: input.zedToken ?? null,
        hopOverheadMs: input.hopOverheadMs,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record,
        idempotentReplay: false,
        event: this.buildCloudEvent(record, "platform_integration.created"),
      };
    } catch (err) {
      this.recordFailure(input.teamId);
      throw err;
    }
  }

  async updateBinding(input: PatchPlatformBindingInput): Promise<{
    record: PlatformIntegrationBindingRecord;
    event: PlatformIntegrationCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);
    const current = await this.repo.findById(input.teamId, input.id);
    if (!current) {
      throw new PlatformIntegrationError(
        "NOT_FOUND",
        "Platform binding not found",
        404,
      );
    }
    if (current.version !== input.expectedVersion) {
      throw new PlatformIntegrationError(
        "VERSION_CONFLICT",
        `Expected version ${input.expectedVersion}, found ${current.version}`,
        409,
      );
    }

    const basePayload =
      current.payloadJson && typeof current.payloadJson === "object"
        ? (current.payloadJson as Record<string, unknown>)
        : {};
    const payloadJson: Record<string, unknown> = {
      ...basePayload,
      ...(input.reason ? { lastUpdateReason: input.reason } : {}),
    };
    const nextZedToken =
      input.zedToken !== undefined ? input.zedToken : current.zedToken;
    const auditChecksum = signPlatformBindingChecksum(
      {
        teamId: input.teamId,
        id: input.id,
        bindingStatus: input.bindingStatus,
        zedToken: nextZedToken,
        version: input.expectedVersion + 1,
        payloadJson,
      },
      this.secretOverride,
    );

    const updated = await this.repo.updateOptimistic({
      teamId: input.teamId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      bindingStatus: input.bindingStatus,
      zedToken: nextZedToken,
      auditChecksum,
      payloadJson,
    });
    if (!updated) {
      throw new PlatformIntegrationError(
        "VERSION_CONFLICT",
        "Concurrent update detected",
        409,
      );
    }

    return {
      record: updated,
      event: this.buildCloudEvent(updated, "platform_integration.updated"),
    };
  }

  async deleteBinding(
    teamId: string,
    id: string,
  ): Promise<{ deleted: boolean }> {
    this.enforceRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    const deleted = await this.repo.deleteById(teamId, id);
    if (!deleted) {
      throw new PlatformIntegrationError(
        "NOT_FOUND",
        "Platform binding not found",
        404,
      );
    }
    return { deleted: true };
  }
}
