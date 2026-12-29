import { randomUUID } from "node:crypto";
import { signRemoteUnshareChecksum } from "./crypto";
import type { RemoteUnshareFenceRepository } from "./repository";
import type {
  CreateRemoteUnshareFenceInput,
  PatchRemoteUnshareFenceInput,
} from "./schema";
import {
  RemoteUnshareFenceError,
  type FenceEvaluationResult,
  type RemoteUnshareCloudEvent,
  type RemoteUnshareFenceRecord,
} from "./types";

const EVENT_TYPE =
  "com.signet.r35.remote_unshare_kill_switch_ip_asn_fence.v1" as const;
const EVENT_SOURCE = "/api/v2/docusend_papermaker/remote-unshare-fence";
const BREAKER_FAILURE_THRESHOLD = 5;
const BREAKER_WINDOW_MS = 30_000;
const RATE_LIMIT_CAPACITY = 60;
const RATE_LIMIT_REFILL_PER_MS = 60 / 60_000;

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export function evaluateFenceAccess(params: {
  status: string;
  requestIp: string;
  requestAsn: string;
  blockedAsns: string[];
  allowlistCidrs: string[];
}): FenceEvaluationResult {
  if (params.status === "REVOKED") {
    return { allowed: false, reason: "REVOKED" };
  }
  const normalizedIp = params.requestIp.trim();
  const isAllowlisted = params.allowlistCidrs.some((entry) => {
    const prefix = entry.split("/")[0]?.trim() ?? "";
    return (
      prefix.length > 0 &&
      normalizedIp.startsWith(prefix.split(".").slice(0, 3).join("."))
    );
  });
  if (isAllowlisted) {
    return { allowed: true, reason: "ALLOWLIST_OVERRIDE" };
  }
  const blocked = params.blockedAsns.some(
    (asn) => asn.toUpperCase() === params.requestAsn.toUpperCase(),
  );
  if (blocked) {
    return { allowed: false, reason: "BLOCKED_ASN" };
  }
  return { allowed: true, reason: "ALLOWED" };
}

export class RemoteUnshareFenceService {
  private readonly repo: RemoteUnshareFenceRepository;
  private readonly secretOverride?: string;
  private readonly failureWindows = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly rateLimitCapacity: number;

  constructor(
    repo: RemoteUnshareFenceRepository,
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
      throw new RemoteUnshareFenceError(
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
      throw new RemoteUnshareFenceError(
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
    record: RemoteUnshareFenceRecord,
    action: string,
  ): RemoteUnshareCloudEvent<Record<string, unknown>> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject: `teams/${record.teamId}/remote-unshare-fence/${record.id}`,
      data: {
        action,
        id: record.id,
        teamId: record.teamId,
        linkId: record.linkId,
        meetsKillSla50Ms: record.revokeLatencyMs < 50,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    };
  }

  async listFences(params: {
    teamId: string;
    linkId?: string;
    limit: number;
  }): Promise<{ items: RemoteUnshareFenceRecord[]; degraded: boolean }> {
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

  async createFence(
    input: CreateRemoteUnshareFenceInput,
    actorUserId: string,
  ): Promise<{
    record: RemoteUnshareFenceRecord;
    idempotentReplay: boolean;
    event: RemoteUnshareCloudEvent<Record<string, unknown>>;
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
            "remote_unshare_fence.replayed",
          ),
        };
      }

      const status = input.revokeImmediately ? "REVOKED" : "ACTIVE";
      const payloadJson: Record<string, unknown> = {
        linkId: input.linkId,
        blockedAsns: input.blockedAsns,
        allowlistCidrs: input.allowlistCidrs,
        meetsKillSla50Ms: input.revokeLatencyMs < 50,
        metadata: input.metadata ?? {},
      };
      const auditChecksum = signRemoteUnshareChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          linkId: input.linkId,
          status,
          payloadJson,
        },
        this.secretOverride,
      );

      const record = await this.repo.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        linkId: input.linkId,
        blockedAsnsJson: input.blockedAsns,
        allowlistCidrsJson: input.allowlistCidrs,
        revokeLatencyMs: input.revokeLatencyMs,
        status,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record,
        idempotentReplay: false,
        event: this.buildCloudEvent(record, "remote_unshare_fence.created"),
      };
    } catch (err) {
      this.recordFailure(input.teamId);
      throw err;
    }
  }

  async updateFence(input: PatchRemoteUnshareFenceInput): Promise<{
    record: RemoteUnshareFenceRecord;
    event: RemoteUnshareCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);
    const current = await this.repo.findById(input.teamId, input.id);
    if (!current) {
      throw new RemoteUnshareFenceError(
        "NOT_FOUND",
        "Remote UNshare fence not found",
        404,
      );
    }
    if (current.version !== input.expectedVersion) {
      throw new RemoteUnshareFenceError(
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
    const auditChecksum = signRemoteUnshareChecksum(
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
      auditChecksum,
      payloadJson,
    });
    if (!updated) {
      throw new RemoteUnshareFenceError(
        "VERSION_CONFLICT",
        "Concurrent update detected",
        409,
      );
    }

    return {
      record: updated,
      event: this.buildCloudEvent(updated, "remote_unshare_fence.updated"),
    };
  }

  async deleteFence(teamId: string, id: string): Promise<{ deleted: boolean }> {
    this.enforceRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    const deleted = await this.repo.deleteById(teamId, id);
    if (!deleted) {
      throw new RemoteUnshareFenceError(
        "NOT_FOUND",
        "Remote UNshare fence not found",
        404,
      );
    }
    return { deleted: true };
  }
}
