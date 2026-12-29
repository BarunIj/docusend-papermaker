import { randomUUID } from "node:crypto";
import { signDealPortalSslChecksum } from "./crypto";
import type { DealPortalCnameSslRepository } from "./repository";
import type {
  CreateDealPortalCnameSslInput,
  PatchDealPortalCnameSslInput,
} from "./schema";
import {
  DealPortalCnameSslError,
  type DealPortalCnameSslCloudEvent,
  type DealPortalCnameSslRecord,
  type DealPortalSslStatus,
} from "./types";

const EVENT_TYPE =
  "com.signet.r35.custom_white_label_deal_portal_cname_edge_ssl.v1" as const;
const EVENT_SOURCE = "/api/v2/docusend_papermaker/deal-portal-cname-ssl";
const BREAKER_FAILURE_THRESHOLD = 5;
const BREAKER_WINDOW_MS = 30_000;
const RATE_LIMIT_CAPACITY = 60;
const RATE_LIMIT_REFILL_PER_MS = 60 / 60_000;
export const VERIFY_SLA_SECONDS = 90;

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export function evaluateCnameVerification(params: {
  cnameTarget: string;
  observedCname?: string;
  verifyLatencySec: number;
}): {
  verified: boolean;
  slaMet: boolean;
  status: DealPortalSslStatus;
  guidance: string;
} {
  if (!params.observedCname) {
    return {
      verified: false,
      slaMet: params.verifyLatencySec < VERIFY_SLA_SECONDS,
      status: "PENDING_DNS",
      guidance: `Create a CNAME record pointing to ${params.cnameTarget}`,
    };
  }
  const normalizedTarget = params.cnameTarget.replace(/\.$/, "").toLowerCase();
  const normalizedObserved = params.observedCname
    .replace(/\.$/, "")
    .toLowerCase();
  if (normalizedObserved !== normalizedTarget) {
    return {
      verified: false,
      slaMet: false,
      status: "DNS_ERROR",
      guidance: `Observed CNAME ${normalizedObserved} does not match expected ${normalizedTarget}`,
    };
  }
  return {
    verified: true,
    slaMet: params.verifyLatencySec < VERIFY_SLA_SECONDS,
    status: "ACTIVE_SSL",
    guidance: "CNAME verified; TLS 1.3 + HSTS edge certificate active",
  };
}

export class DealPortalCnameSslService {
  private readonly repo: DealPortalCnameSslRepository;
  private readonly secretOverride?: string;
  private readonly failureWindows = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly rateLimitCapacity: number;

  constructor(
    repo: DealPortalCnameSslRepository,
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
      throw new DealPortalCnameSslError(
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
      throw new DealPortalCnameSslError(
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
    record: DealPortalCnameSslRecord,
    action: string,
  ): DealPortalCnameSslCloudEvent<Record<string, unknown>> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject: `teams/${record.teamId}/deal-portal-cname-ssl/${record.id}`,
      data: {
        action,
        id: record.id,
        teamId: record.teamId,
        hostname: record.hostname,
        cnameTarget: record.cnameTarget,
        tlsVersion: record.tlsVersion,
        hstsEnabled: record.hstsEnabled,
        verifyLatencySec: record.verifyLatencySec,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    };
  }

  async listPortals(params: {
    teamId: string;
    hostname?: string;
    limit: number;
  }): Promise<{ items: DealPortalCnameSslRecord[]; degraded: boolean }> {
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

  async createPortal(
    input: CreateDealPortalCnameSslInput,
    actorUserId: string,
  ): Promise<{
    record: DealPortalCnameSslRecord;
    idempotentReplay: boolean;
    event: DealPortalCnameSslCloudEvent<Record<string, unknown>>;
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
          event: this.buildCloudEvent(existing, "deal_portal_ssl.replayed"),
        };
      }

      const evaluation = evaluateCnameVerification({
        cnameTarget: input.cnameTarget,
        observedCname: input.observedCname,
        verifyLatencySec: input.verifyLatencySec,
      });
      const tlsVersion = "TLSv1.3";
      const payloadJson: Record<string, unknown> = {
        hostname: input.hostname,
        cnameTarget: input.cnameTarget,
        observedCname: input.observedCname ?? null,
        slaMet: evaluation.slaMet,
        guidance: evaluation.guidance,
        metadata: input.metadata ?? {},
      };
      const auditChecksum = signDealPortalSslChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          hostname: input.hostname,
          tlsVersion,
          status: evaluation.status,
          payloadJson,
        },
        this.secretOverride,
      );

      const record = await this.repo.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        hostname: input.hostname,
        cnameTarget: input.cnameTarget,
        tlsVersion,
        hstsEnabled: input.hstsEnabled,
        verifyLatencySec: input.verifyLatencySec,
        status: evaluation.status,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record,
        idempotentReplay: false,
        event: this.buildCloudEvent(record, "deal_portal_ssl.created"),
      };
    } catch (err) {
      this.recordFailure(input.teamId);
      throw err;
    }
  }

  async updatePortal(input: PatchDealPortalCnameSslInput): Promise<{
    record: DealPortalCnameSslRecord;
    event: DealPortalCnameSslCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);
    const current = await this.repo.findById(input.teamId, input.id);
    if (!current) {
      throw new DealPortalCnameSslError(
        "NOT_FOUND",
        "Deal portal CNAME SSL record not found",
        404,
      );
    }
    if (current.version !== input.expectedVersion) {
      throw new DealPortalCnameSslError(
        "VERSION_CONFLICT",
        `Expected version ${input.expectedVersion}, found ${current.version}`,
        409,
      );
    }

    const nextLatency = input.verifyLatencySec ?? current.verifyLatencySec;
    const evaluation = input.observedCname
      ? evaluateCnameVerification({
          cnameTarget: current.cnameTarget,
          observedCname: input.observedCname,
          verifyLatencySec: nextLatency,
        })
      : null;
    const nextStatus = evaluation ? evaluation.status : input.status;

    const basePayload =
      current.payloadJson && typeof current.payloadJson === "object"
        ? (current.payloadJson as Record<string, unknown>)
        : {};
    const payloadJson: Record<string, unknown> = {
      ...basePayload,
      ...(input.observedCname ? { observedCname: input.observedCname } : {}),
      ...(evaluation
        ? { slaMet: evaluation.slaMet, guidance: evaluation.guidance }
        : {}),
    };
    const auditChecksum = signDealPortalSslChecksum(
      {
        teamId: input.teamId,
        id: input.id,
        status: nextStatus,
        version: input.expectedVersion + 1,
        payloadJson,
      },
      this.secretOverride,
    );

    const updated = await this.repo.updateOptimistic({
      teamId: input.teamId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      verifyLatencySec: nextLatency,
      auditChecksum,
      payloadJson,
    });
    if (!updated) {
      throw new DealPortalCnameSslError(
        "VERSION_CONFLICT",
        "Concurrent update detected",
        409,
      );
    }

    return {
      record: updated,
      event: this.buildCloudEvent(updated, "deal_portal_ssl.updated"),
    };
  }

  async deletePortal(
    teamId: string,
    id: string,
  ): Promise<{ deleted: boolean }> {
    this.enforceRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    const deleted = await this.repo.deleteById(teamId, id);
    if (!deleted) {
      throw new DealPortalCnameSslError(
        "NOT_FOUND",
        "Deal portal CNAME SSL record not found",
        404,
      );
    }
    return { deleted: true };
  }
}
