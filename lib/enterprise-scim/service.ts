import { randomUUID } from "node:crypto";
import {
  computeChainedAuditHash,
  GENESIS_AUDIT_HASH,
  signScimChecksum,
} from "./crypto";
import type { EnterpriseScimRepository } from "./repository";
import type {
  CreateEnterpriseScimInput,
  PatchEnterpriseScimInput,
} from "./schema";
import {
  EnterpriseScimError,
  type EnterpriseScimCloudEvent,
  type EnterpriseScimSyncRecord,
} from "./types";

const EVENT_TYPE =
  "com.signet.r35.sso_saml_oidc_scim_immutable_audit_log.v1" as const;
const EVENT_SOURCE = "/api/v2/docusend_papermaker/enterprise-scim";
const BREAKER_FAILURE_THRESHOLD = 5;
const BREAKER_WINDOW_MS = 30_000;
const RATE_LIMIT_CAPACITY = 60;
const RATE_LIMIT_REFILL_PER_MS = 60 / 60_000;

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export function mapScimGroupToRebacTuples(params: {
  teamId: string;
  externalGroupId: string;
  mappedRole: string;
  memberPrincipals: string[];
}): Array<{ object: string; relation: string; subject: string }> {
  const relation = params.mappedRole.toLowerCase();
  const unique = Array.from(new Set(params.memberPrincipals));
  return unique.map((principal) => ({
    object: `team:${params.teamId}`,
    relation,
    subject: `user:${principal}`,
  }));
}

export class EnterpriseScimService {
  private readonly repo: EnterpriseScimRepository;
  private readonly secretOverride?: string;
  private readonly failureWindows = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly rateLimitCapacity: number;

  constructor(
    repo: EnterpriseScimRepository,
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
      throw new EnterpriseScimError(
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
      throw new EnterpriseScimError(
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
    record: EnterpriseScimSyncRecord,
    action: string,
  ): EnterpriseScimCloudEvent<Record<string, unknown>> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject: `teams/${record.teamId}/enterprise-scim/${record.id}`,
      data: {
        action,
        id: record.id,
        teamId: record.teamId,
        idpProtocol: record.idpProtocol,
        externalGroupId: record.externalGroupId,
        mappedRole: record.mappedRole,
        tupleCount: record.tupleCount,
        meetsSla50Ms: record.propagationMs < 50,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    };
  }

  async listSyncs(params: {
    teamId: string;
    externalGroupId?: string;
    limit: number;
  }): Promise<{ items: EnterpriseScimSyncRecord[]; degraded: boolean }> {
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

  async createSync(
    input: CreateEnterpriseScimInput,
    actorUserId: string,
  ): Promise<{
    record: EnterpriseScimSyncRecord;
    idempotentReplay: boolean;
    event: EnterpriseScimCloudEvent<Record<string, unknown>>;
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
          event: this.buildCloudEvent(existing, "enterprise_scim.replayed"),
        };
      }

      const tuples = mapScimGroupToRebacTuples({
        teamId: input.teamId,
        externalGroupId: input.externalGroupId,
        mappedRole: input.mappedRole,
        memberPrincipals: input.memberPrincipals,
      });
      const latest = await this.repo.findLatest(input.teamId);
      const prevAuditHash = latest?.auditChecksum ?? GENESIS_AUDIT_HASH;

      const payloadJson: Record<string, unknown> = {
        idpProtocol: input.idpProtocol,
        externalGroupId: input.externalGroupId,
        mappedRole: input.mappedRole,
        tuples,
        propagationMs: input.propagationMs,
        meetsSla50Ms: input.propagationMs < 50,
        prevAuditHash,
        chainHash: computeChainedAuditHash(prevAuditHash, {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          externalGroupId: input.externalGroupId,
          tupleCount: tuples.length,
        }),
        metadata: input.metadata ?? {},
      };
      const auditChecksum = signScimChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          prevAuditHash,
          payloadJson,
        },
        this.secretOverride,
      );

      const record = await this.repo.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        idpProtocol: input.idpProtocol,
        externalGroupId: input.externalGroupId,
        mappedRole: input.mappedRole,
        tupleCount: tuples.length,
        propagationMs: input.propagationMs,
        prevAuditHash,
        status: "SYNCED",
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record,
        idempotentReplay: false,
        event: this.buildCloudEvent(record, "enterprise_scim.created"),
      };
    } catch (err) {
      this.recordFailure(input.teamId);
      throw err;
    }
  }

  async updateSync(input: PatchEnterpriseScimInput): Promise<{
    record: EnterpriseScimSyncRecord;
    event: EnterpriseScimCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);
    const current = await this.repo.findById(input.teamId, input.id);
    if (!current) {
      throw new EnterpriseScimError(
        "NOT_FOUND",
        "SCIM sync record not found",
        404,
      );
    }
    if (current.version !== input.expectedVersion) {
      throw new EnterpriseScimError(
        "VERSION_CONFLICT",
        `Expected version ${input.expectedVersion}, found ${current.version}`,
        409,
      );
    }

    const mappedRole = input.mappedRole ?? current.mappedRole;
    const basePayload =
      current.payloadJson && typeof current.payloadJson === "object"
        ? (current.payloadJson as Record<string, unknown>)
        : {};
    const payloadJson: Record<string, unknown> = {
      ...basePayload,
      mappedRole,
      ...(input.reason ? { lastUpdateReason: input.reason } : {}),
    };
    const auditChecksum = signScimChecksum(
      {
        teamId: input.teamId,
        id: input.id,
        status: input.status,
        mappedRole,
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
      mappedRole,
      auditChecksum,
      payloadJson,
    });
    if (!updated) {
      throw new EnterpriseScimError(
        "VERSION_CONFLICT",
        "Concurrent update detected",
        409,
      );
    }

    return {
      record: updated,
      event: this.buildCloudEvent(updated, "enterprise_scim.updated"),
    };
  }

  async deleteSync(teamId: string, id: string): Promise<{ deleted: boolean }> {
    this.enforceRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    const deleted = await this.repo.deleteById(teamId, id);
    if (!deleted) {
      throw new EnterpriseScimError(
        "NOT_FOUND",
        "SCIM sync record not found",
        404,
      );
    }
    return { deleted: true };
  }
}
