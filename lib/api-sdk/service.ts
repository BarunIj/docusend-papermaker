import { randomUUID } from "node:crypto";
import { generateApiKeyGrant, signApiSdkChecksum } from "./crypto";
import type { ApiSdkRepository } from "./repository";
import type { CreateApiKeyGrantInput, PatchApiKeyGrantInput } from "./schema";
import {
  ApiSdkError,
  type ApiKeyGrantRecord,
  type ApiSdkCloudEvent,
} from "./types";

const EVENT_TYPE =
  "com.signet.r35.frozen_v1_0_openapi_grpc_typed_client_sdks.v1" as const;
const EVENT_SOURCE = "/api/v2/docusend_papermaker/api-sdk";
const BREAKER_FAILURE_THRESHOLD = 5;
const BREAKER_WINDOW_MS = 30_000;
const RATE_LIMIT_CAPACITY = 60;
const RATE_LIMIT_REFILL_PER_MS = 60 / 60_000;

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export class ApiSdkService {
  private readonly repo: ApiSdkRepository;
  private readonly secretOverride?: string;
  private readonly failureWindows = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly rateLimitCapacity: number;

  constructor(
    repo: ApiSdkRepository,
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
      throw new ApiSdkError(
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
      throw new ApiSdkError(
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
    record: ApiKeyGrantRecord,
    action: string,
  ): ApiSdkCloudEvent<Record<string, unknown>> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject: `teams/${record.teamId}/api-key-grants/${record.id}`,
      data: {
        action,
        id: record.id,
        teamId: record.teamId,
        keyPrefix: record.keyPrefix,
        sdkLanguage: record.sdkLanguage,
        contractVersion: record.contractVersion,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    };
  }

  async listGrants(params: {
    teamId: string;
    status?: string;
    limit: number;
  }): Promise<{ items: ApiKeyGrantRecord[]; degraded: boolean }> {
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

  async createGrant(
    input: CreateApiKeyGrantInput,
    actorUserId: string,
  ): Promise<{
    record: ApiKeyGrantRecord;
    plainKey?: string;
    idempotentReplay: boolean;
    event: ApiSdkCloudEvent<Record<string, unknown>>;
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
          event: this.buildCloudEvent(existing, "api_key_grant.replayed"),
        };
      }

      const { plainKey, keyPrefix, keyHash } = generateApiKeyGrant();
      const payloadJson: Record<string, unknown> = {
        sdkLanguage: input.sdkLanguage,
        contractVersion: input.contractVersion,
        scopes: input.scopes,
        metadata: input.metadata ?? {},
        openApiFrozen: true,
        grpcProtoPackage: "signet.docusend.v1",
      };
      const auditChecksum = signApiSdkChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          keyPrefix,
          keyHash,
          payloadJson,
        },
        this.secretOverride,
      );

      const record = await this.repo.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        keyPrefix,
        keyHash,
        sdkLanguage: input.sdkLanguage,
        contractVersion: input.contractVersion,
        scopesJson: input.scopes,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        status: "ACTIVE",
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record,
        plainKey,
        idempotentReplay: false,
        event: this.buildCloudEvent(record, "api_key_grant.created"),
      };
    } catch (err) {
      this.recordFailure(input.teamId);
      throw err;
    }
  }

  async updateGrant(input: PatchApiKeyGrantInput): Promise<{
    record: ApiKeyGrantRecord;
    event: ApiSdkCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);
    const current = await this.repo.findById(input.teamId, input.id);
    if (!current) {
      throw new ApiSdkError("NOT_FOUND", "API key grant not found", 404);
    }
    if (current.version !== input.expectedVersion) {
      throw new ApiSdkError(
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
      ...(input.scopes ? { scopes: input.scopes } : {}),
      ...(input.reason ? { lastUpdateReason: input.reason } : {}),
    };
    const auditChecksum = signApiSdkChecksum(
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
      scopesJson: input.scopes,
      auditChecksum,
      payloadJson,
    });
    if (!updated) {
      throw new ApiSdkError(
        "VERSION_CONFLICT",
        "Concurrent update detected",
        409,
      );
    }

    return {
      record: updated,
      event: this.buildCloudEvent(updated, "api_key_grant.updated"),
    };
  }

  async deleteGrant(teamId: string, id: string): Promise<{ deleted: boolean }> {
    this.enforceRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    const deleted = await this.repo.deleteById(teamId, id);
    if (!deleted) {
      throw new ApiSdkError("NOT_FOUND", "API key grant not found", 404);
    }
    return { deleted: true };
  }
}
