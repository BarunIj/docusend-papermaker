import { randomUUID } from "node:crypto";

import { signVersionDiffChecksum } from "./crypto";
import type { VersionDiffOverlayRepository } from "./repository";
import type { CreateVersionDiffInput, PatchVersionDiffInput } from "./schema";
import {
  type VersionDiffCloudEvent,
  VersionDiffOverlayError,
  type VersionDiffOverlayRecord,
} from "./types";

const EVENT_TYPE =
  "com.signet.r35.redline_version_diff_visual_overlay.v1" as const;
const EVENT_SOURCE = "/api/v2/docusend_papermaker/version-diff-overlay";
const BREAKER_FAILURE_THRESHOLD = 5;
const BREAKER_WINDOW_MS = 30_000;
const RATE_LIMIT_CAPACITY = 60;
const RATE_LIMIT_REFILL_PER_MS = 60 / 60_000;

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export class VersionDiffOverlayService {
  private readonly repo: VersionDiffOverlayRepository;
  private readonly secretOverride?: string;
  private readonly failureWindows = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly rateLimitCapacity: number;

  constructor(
    repo: VersionDiffOverlayRepository,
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
      throw new VersionDiffOverlayError(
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
      throw new VersionDiffOverlayError(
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
    record: VersionDiffOverlayRecord,
    action: string,
  ): VersionDiffCloudEvent<Record<string, unknown>> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject: `teams/${record.teamId}/version-diff-overlay/${record.id}`,
      data: {
        action,
        id: record.id,
        teamId: record.teamId,
        documentId: record.documentId,
        fromVersion: record.fromVersion,
        toVersion: record.toVersion,
        meetsRenderSla1500Ms: record.renderLatencyMs < 1500,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    };
  }

  async listOverlays(params: {
    teamId: string;
    documentId?: string;
    limit: number;
  }): Promise<{ items: VersionDiffOverlayRecord[]; degraded: boolean }> {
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

  async createOverlay(
    input: CreateVersionDiffInput,
    actorUserId: string,
  ): Promise<{
    record: VersionDiffOverlayRecord;
    idempotentReplay: boolean;
    event: VersionDiffCloudEvent<Record<string, unknown>>;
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
            "version_diff_overlay.replayed",
          ),
        };
      }

      const status = "READY";
      const payloadJson: Record<string, unknown> = {
        documentId: input.documentId,
        fromVersion: input.fromVersion,
        toVersion: input.toVersion,
        structuralBlockAligned: input.structuralBlockAligned,
        deltaCount: input.deltas.length,
        meetsRenderSla1500Ms: input.renderLatencyMs < 1500,
        immutableHistoryPreserved: true,
        metadata: input.metadata ?? {},
      };
      const auditChecksum = signVersionDiffChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          documentId: input.documentId,
          fromVersion: input.fromVersion,
          toVersion: input.toVersion,
          deltas: input.deltas,
          payloadJson,
        },
        this.secretOverride,
      );

      const record = await this.repo.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        fromVersion: input.fromVersion,
        toVersion: input.toVersion,
        renderLatencyMs: input.renderLatencyMs,
        deltasJson: input.deltas,
        status,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record,
        idempotentReplay: false,
        event: this.buildCloudEvent(record, "version_diff_overlay.created"),
      };
    } catch (err) {
      this.recordFailure(input.teamId);
      throw err;
    }
  }

  async updateOverlay(input: PatchVersionDiffInput): Promise<{
    record: VersionDiffOverlayRecord;
    event: VersionDiffCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);
    const current = await this.repo.findById(input.teamId, input.id);
    if (!current) {
      throw new VersionDiffOverlayError(
        "NOT_FOUND",
        "Version diff overlay not found",
        404,
      );
    }
    if (current.version !== input.expectedVersion) {
      throw new VersionDiffOverlayError(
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
    const auditChecksum = signVersionDiffChecksum(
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
      throw new VersionDiffOverlayError(
        "VERSION_CONFLICT",
        "Concurrent update detected",
        409,
      );
    }

    return {
      record: updated,
      event: this.buildCloudEvent(updated, "version_diff_overlay.updated"),
    };
  }

  async deleteOverlay(
    teamId: string,
    id: string,
  ): Promise<{ deleted: boolean }> {
    this.enforceRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    const deleted = await this.repo.deleteById(teamId, id);
    if (!deleted) {
      throw new VersionDiffOverlayError(
        "NOT_FOUND",
        "Version diff overlay not found",
        404,
      );
    }
    return { deleted: true };
  }
}
