import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";

import { signShardAuditChecksum } from "./crypto";
import type { MultiRegionRepository } from "./repository";
import {
  GLOBAL_TTFB_P95_SLA_MS,
  MULTI_REGION_EVENT_SOURCE,
  MULTI_REGION_EVENT_TYPE,
  MULTI_REGION_FEATURE_ID,
  MultiRegionError,
  SUPPORTED_REGIONS,
  type CreateRegionalShardInput,
  type DeleteRegionalShardInput,
  type ListRegionalShardsFilter,
  type RegionalShardRecord,
  type RegionalShardStatus,
  type UpdateRegionalShardInput,
} from "./types";

const SUPPORTED_REGION_SET = new Set<string>(SUPPORTED_REGIONS);

export interface MultiRegionCloudEventData {
  featureId: typeof MULTI_REGION_FEATURE_ID;
  action: "CREATED" | "REPLAYED" | "UPDATED" | "DELETED";
  teamId: string;
  shardId: string;
  homeRegion: string;
  replicaRegions: string[];
  ttfbP95Ms: number;
  slaCompliant: boolean;
  status: RegionalShardStatus;
  version: number;
  actorUserId: string;
  auditChecksum: string;
}

export interface MultiRegionMutationResult {
  record: RegionalShardRecord;
  idempotentReplay: boolean;
  slaCompliant: boolean;
  event: CloudEventEnvelope<MultiRegionCloudEventData>;
}

export interface MultiRegionDeleteResult {
  deleted: boolean;
  id: string;
  teamId: string;
  event: CloudEventEnvelope<MultiRegionCloudEventData>;
}

export interface MultiRegionServiceOptions {
  repository: MultiRegionRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
}

export function validateRegionRouting(
  homeRegion: string,
  replicaRegions: string[],
): void {
  if (!SUPPORTED_REGION_SET.has(homeRegion)) {
    throw new MultiRegionError(
      400,
      "UNSUPPORTED_HOME_REGION",
      `Home region "${homeRegion}" is not supported.`,
    );
  }
  if (replicaRegions.length === 0) {
    throw new MultiRegionError(
      400,
      "MISSING_REPLICA_REGIONS",
      "At least one replica region is required for active-active geo-replication.",
    );
  }
  const seen = new Set<string>();
  for (const replica of replicaRegions) {
    if (!SUPPORTED_REGION_SET.has(replica)) {
      throw new MultiRegionError(
        400,
        "UNSUPPORTED_REPLICA_REGION",
        `Replica region "${replica}" is not supported.`,
      );
    }
    if (replica === homeRegion) {
      throw new MultiRegionError(
        400,
        "HOME_IN_REPLICAS",
        `Replica regions cannot include homeRegion "${homeRegion}".`,
      );
    }
    if (seen.has(replica)) {
      throw new MultiRegionError(
        400,
        "DUPLICATE_REPLICA_REGION",
        `Duplicate replica region "${replica}" is not allowed.`,
      );
    }
    seen.add(replica);
  }
}

export function evaluateTtfbSla(ttfbP95Ms: number): boolean {
  return ttfbP95Ms > 0 && ttfbP95Ms < GLOBAL_TTFB_P95_SLA_MS;
}

function assertTtfbSlaForStatus(
  ttfbP95Ms: number,
  status: RegionalShardStatus,
): boolean {
  const compliant = evaluateTtfbSla(ttfbP95Ms);
  if (status === "ACTIVE_ACTIVE" && !compliant) {
    throw new MultiRegionError(
      400,
      "TTFB_SLA_VIOLATION",
      `ACTIVE_ACTIVE shards must satisfy global P95 TTFB < ${GLOBAL_TTFB_P95_SLA_MS}ms (received ${ttfbP95Ms}ms).`,
    );
  }
  return compliant;
}

export class MultiRegionService {
  private readonly repository: MultiRegionRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => number;

  constructor(options: MultiRegionServiceOptions) {
    this.repository = options.repository;
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.now = options.now ?? (() => Date.now());
  }

  private assertResilience(teamId: string): void {
    const nowMs = this.now();
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new MultiRegionError(
        503,
        "CIRCUIT_OPEN",
        "Multi-region control plane circuit breaker is open for this tenant.",
        15,
      );
    }
    const rate = this.rateLimiter.consume(teamId, 1, nowMs);
    if (!rate.allowed) {
      throw new MultiRegionError(
        429,
        "RATE_LIMITED",
        "Rate limit exceeded for multi-region operations.",
        rate.retryAfterSec,
      );
    }
  }

  private assertTenantIsolation(
    record: RegionalShardRecord,
    teamId: string,
  ): void {
    if (record.teamId !== teamId) {
      throw new MultiRegionError(
        403,
        "CROSS_TENANT_ACCESS",
        "Forbidden: shard does not belong to the authenticated team.",
      );
    }
  }

  private buildEvent(params: {
    action: MultiRegionCloudEventData["action"];
    record: RegionalShardRecord;
    actorUserId: string;
    slaCompliant: boolean;
  }): CloudEventEnvelope<MultiRegionCloudEventData> {
    return createCloudEvent<MultiRegionCloudEventData>({
      type: MULTI_REGION_EVENT_TYPE,
      source: MULTI_REGION_EVENT_SOURCE,
      subject: `teams/${params.record.teamId}/shards/${params.record.id}`,
      data: {
        featureId: MULTI_REGION_FEATURE_ID,
        action: params.action,
        teamId: params.record.teamId,
        shardId: params.record.id,
        homeRegion: params.record.homeRegion,
        replicaRegions: params.record.replicaRegions,
        ttfbP95Ms: params.record.ttfbP95Ms,
        slaCompliant: params.slaCompliant,
        status: params.record.status,
        version: params.record.version,
        actorUserId: params.actorUserId,
        auditChecksum: params.record.auditChecksum,
      },
    });
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (!(error instanceof MultiRegionError) || error.httpStatus >= 500) {
        this.circuitBreaker.recordFailure(teamId, this.now());
      }
      throw error;
    }
  }

  async listShards(
    filter: ListRegionalShardsFilter,
  ): Promise<{ shards: RegionalShardRecord[]; degraded: boolean }> {
    this.assertResilience(filter.teamId);
    const shards = await this.runWithCircuitBreaker(filter.teamId, () =>
      this.repository.listByTeam(filter),
    );
    const degraded = shards.some(
      (shard) =>
        shard.status === "DEGRADED" || !evaluateTtfbSla(shard.ttfbP95Ms),
    );
    return { shards, degraded };
  }

  async getShardById(teamId: string, id: string): Promise<RegionalShardRecord> {
    this.assertResilience(teamId);
    const record = await this.runWithCircuitBreaker(teamId, () =>
      this.repository.findById(teamId, id),
    );
    if (!record) {
      throw new MultiRegionError(
        404,
        "SHARD_NOT_FOUND",
        `Regional shard "${id}" was not found for this team.`,
      );
    }
    this.assertTenantIsolation(record, teamId);
    return record;
  }

  async createShard(
    input: CreateRegionalShardInput,
    actorUserId: string,
  ): Promise<MultiRegionMutationResult> {
    this.assertResilience(input.teamId);
    const ttfbP95Ms = input.ttfbP95Ms ?? 48;
    const status = input.status ?? "ACTIVE_ACTIVE";
    const payloadJson = input.payloadJson ?? {};

    validateRegionRouting(input.homeRegion, input.replicaRegions);
    const slaCompliant = assertTtfbSlaForStatus(ttfbP95Ms, status);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        this.assertTenantIsolation(existing, input.teamId);
        const existingSlaCompliant = evaluateTtfbSla(existing.ttfbP95Ms);
        return {
          record: existing,
          idempotentReplay: true,
          slaCompliant: existingSlaCompliant,
          event: this.buildEvent({
            action: "REPLAYED",
            record: existing,
            actorUserId,
            slaCompliant: existingSlaCompliant,
          }),
        };
      }

      const sortedReplicas = [...input.replicaRegions].sort();
      const auditChecksum = signShardAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          homeRegion: input.homeRegion,
          replicaRegions: sortedReplicas,
          ttfbP95Ms,
          status,
          version: 1,
          payloadJson,
        },
        this.signingSecret,
      );

      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        homeRegion: input.homeRegion,
        replicaRegions: sortedReplicas,
        ttfbP95Ms,
        status,
        version: 1,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record: created,
        idempotentReplay: false,
        slaCompliant,
        event: this.buildEvent({
          action: "CREATED",
          record: created,
          actorUserId,
          slaCompliant,
        }),
      };
    });
  }

  async updateShard(
    input: UpdateRegionalShardInput,
    actorUserId: string,
  ): Promise<MultiRegionMutationResult> {
    this.assertResilience(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const current = await this.repository.findById(input.teamId, input.id);
      if (!current) {
        throw new MultiRegionError(
          404,
          "SHARD_NOT_FOUND",
          `Regional shard "${input.id}" was not found for this team.`,
        );
      }
      this.assertTenantIsolation(current, input.teamId);

      if (current.version !== input.expectedVersion) {
        throw new MultiRegionError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, current version is ${current.version}.`,
        );
      }

      const nextHomeRegion = input.homeRegion ?? current.homeRegion;
      const nextReplicas = input.replicaRegions
        ? [...input.replicaRegions].sort()
        : [...current.replicaRegions];
      const nextTtfbP95Ms = input.ttfbP95Ms ?? current.ttfbP95Ms;
      const nextStatus = input.status ?? current.status;
      const nextPayloadJson = input.payloadJson ?? current.payloadJson;
      const nextVersion = current.version + 1;

      validateRegionRouting(nextHomeRegion, nextReplicas);
      const slaCompliant = assertTtfbSlaForStatus(nextTtfbP95Ms, nextStatus);

      const auditChecksum = signShardAuditChecksum(
        {
          teamId: current.teamId,
          idempotencyKey: current.idempotencyKey,
          homeRegion: nextHomeRegion,
          replicaRegions: nextReplicas,
          ttfbP95Ms: nextTtfbP95Ms,
          status: nextStatus,
          version: nextVersion,
          payloadJson: nextPayloadJson,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateWithVersion({
        teamId: current.teamId,
        id: current.id,
        expectedVersion: input.expectedVersion,
        data: {
          homeRegion: nextHomeRegion,
          replicaRegions: nextReplicas,
          ttfbP95Ms: nextTtfbP95Ms,
          status: nextStatus,
          version: nextVersion,
          auditChecksum,
          payloadJson: nextPayloadJson,
        },
      });

      if (!updated) {
        throw new MultiRegionError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict while updating shard "${input.id}".`,
        );
      }

      return {
        record: updated,
        idempotentReplay: false,
        slaCompliant,
        event: this.buildEvent({
          action: "UPDATED",
          record: updated,
          actorUserId,
          slaCompliant,
        }),
      };
    });
  }

  async deleteShard(
    input: DeleteRegionalShardInput,
    actorUserId: string,
  ): Promise<MultiRegionDeleteResult> {
    this.assertResilience(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const current = await this.repository.findById(input.teamId, input.id);
      if (!current) {
        throw new MultiRegionError(
          404,
          "SHARD_NOT_FOUND",
          `Regional shard "${input.id}" was not found for this team.`,
        );
      }
      this.assertTenantIsolation(current, input.teamId);

      if (
        input.expectedVersion !== undefined &&
        current.version !== input.expectedVersion
      ) {
        throw new MultiRegionError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, current version is ${current.version}.`,
        );
      }

      const deleted = await this.repository.delete({
        teamId: input.teamId,
        id: input.id,
        expectedVersion: input.expectedVersion,
      });

      if (!deleted) {
        throw new MultiRegionError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict while deleting shard "${input.id}".`,
        );
      }

      return {
        deleted: true,
        id: current.id,
        teamId: current.teamId,
        event: this.buildEvent({
          action: "DELETED",
          record: current,
          actorUserId,
          slaCompliant: evaluateTtfbSla(current.ttfbP95Ms),
        }),
      };
    });
  }
}
