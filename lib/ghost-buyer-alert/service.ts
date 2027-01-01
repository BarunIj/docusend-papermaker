import { randomUUID } from "node:crypto";

import { signGhostBuyerChecksum } from "./crypto";
import type { GhostBuyerAlertRepository } from "./repository";
import type {
  CreateGhostBuyerAlertInput,
  PatchGhostBuyerAlertInput,
} from "./schema";
import {
  GhostBuyerAlertError,
  type GhostBuyerAlertRecord,
  type GhostBuyerCloudEvent,
} from "./types";

const EVENT_TYPE =
  "com.signet.r35.executive_diligence_digest_ghost_buyer_alert.v1" as const;
const EVENT_SOURCE = "/api/v2/docusend_papermaker/ghost-buyer-alert";
const ASN_CONFIDENCE_THRESHOLD = 0.75;
const BREAKER_FAILURE_THRESHOLD = 5;
const BREAKER_WINDOW_MS = 30_000;
const RATE_LIMIT_CAPACITY = 60;
const RATE_LIMIT_REFILL_PER_MS = 60 / 60_000;

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export class GhostBuyerAlertService {
  private readonly repo: GhostBuyerAlertRepository;
  private readonly secretOverride?: string;
  private readonly failureWindows = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly rateLimitCapacity: number;

  constructor(
    repo: GhostBuyerAlertRepository,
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
      throw new GhostBuyerAlertError(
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
      throw new GhostBuyerAlertError(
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
    record: GhostBuyerAlertRecord,
    action: string,
  ): GhostBuyerCloudEvent<Record<string, unknown>> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject: `teams/${record.teamId}/ghost-buyer-alert/${record.id}`,
      data: {
        action,
        id: record.id,
        teamId: record.teamId,
        dataroomId: record.dataroomId,
        asnConfidence: record.asnConfidence,
        meetsForwardAlertSla15Min: record.alertLatencyMin < 15,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    };
  }

  async listAlerts(params: {
    teamId: string;
    dataroomId?: string;
    limit: number;
  }): Promise<{ items: GhostBuyerAlertRecord[]; degraded: boolean }> {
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

  async createAlert(
    input: CreateGhostBuyerAlertInput,
    actorUserId: string,
  ): Promise<{
    record: GhostBuyerAlertRecord;
    idempotentReplay: boolean;
    event: GhostBuyerCloudEvent<Record<string, unknown>>;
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
          event: this.buildCloudEvent(existing, "ghost_buyer_alert.replayed"),
        };
      }

      // Suppress VPN false positives unless ASN confidence >= 0.75
      const status =
        input.isKnownVpnAsn || input.asnConfidence < ASN_CONFIDENCE_THRESHOLD
          ? "VPN_SUPPRESSED"
          : "OPEN";

      const payloadJson: Record<string, unknown> = {
        dataroomId: input.dataroomId,
        asnConfidence: input.asnConfidence,
        isKnownVpnAsn: input.isKnownVpnAsn,
        distinctForwardDevices: input.distinctForwardDevices,
        meetsForwardAlertSla15Min: input.alertLatencyMin < 15,
        digestSummary: input.digestSummary ?? "Syndicate forwarding heuristic",
        metadata: input.metadata ?? {},
      };
      const auditChecksum = signGhostBuyerChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          dataroomId: input.dataroomId,
          status,
          payloadJson,
        },
        this.secretOverride,
      );

      const record = await this.repo.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        dataroomId: input.dataroomId,
        asnConfidence: input.asnConfidence,
        alertLatencyMin: input.alertLatencyMin,
        status,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record,
        idempotentReplay: false,
        event: this.buildCloudEvent(record, "ghost_buyer_alert.created"),
      };
    } catch (err) {
      this.recordFailure(input.teamId);
      throw err;
    }
  }

  async updateAlert(input: PatchGhostBuyerAlertInput): Promise<{
    record: GhostBuyerAlertRecord;
    event: GhostBuyerCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);
    const current = await this.repo.findById(input.teamId, input.id);
    if (!current) {
      throw new GhostBuyerAlertError(
        "NOT_FOUND",
        "Ghost-buyer alert not found",
        404,
      );
    }
    if (current.version !== input.expectedVersion) {
      throw new GhostBuyerAlertError(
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
    const auditChecksum = signGhostBuyerChecksum(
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
      throw new GhostBuyerAlertError(
        "VERSION_CONFLICT",
        "Concurrent update detected",
        409,
      );
    }

    return {
      record: updated,
      event: this.buildCloudEvent(updated, "ghost_buyer_alert.updated"),
    };
  }

  async deleteAlert(teamId: string, id: string): Promise<{ deleted: boolean }> {
    this.enforceRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    const deleted = await this.repo.deleteById(teamId, id);
    if (!deleted) {
      throw new GhostBuyerAlertError(
        "NOT_FOUND",
        "Ghost-buyer alert not found",
        404,
      );
    }
    return { deleted: true };
  }
}
