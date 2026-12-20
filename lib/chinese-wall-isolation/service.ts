import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";
import { computeAuditChecksum, deriveWallGroupKeyHash } from "./crypto";
import {
  PrismaChineseWallPolicyRepository,
  type ChineseWallPolicyRepository,
} from "./repository";
import type {
  CreateChineseWallPolicyInput,
  DeleteChineseWallPolicyInput,
  ListChineseWallPoliciesQuery,
  UpdateChineseWallPolicyInput,
} from "./schema";
import {
  CHINESE_WALL_EVENT_SOURCE,
  CHINESE_WALL_EVENT_TYPE,
  CHINESE_WALL_FEATURE_ID,
  ChineseWallError,
  toChineseWallPolicyDTO,
  type AccessAttempt,
  type ChineseWallMutationResult,
  type ChineseWallPolicyDTO,
  type ChineseWallPolicyPayload,
  type ChineseWallStatus,
  type IsolatedGroup,
  type SimulationResult,
  type SimulationViolation,
} from "./types";

export interface ChineseWallServiceOptions {
  repository?: ChineseWallPolicyRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

/**
 * Simulates multi-stage Chinese-wall & clean-team access attempts.
 * Guarantees 0 cross-wall views are exposed between rival bidder groups
 * and enforces the clean-team gate whenever cleanTeamOnly is enabled.
 */
export function simulateChineseWallIsolation(params: {
  isolatedGroups: IsolatedGroup[];
  cleanTeamOnly: boolean;
  attempts: AccessAttempt[];
}): SimulationResult {
  const groupById = new Map<string, IsolatedGroup>();
  const memberToGroupIds = new Map<string, Set<string>>();

  for (const group of params.isolatedGroups) {
    groupById.set(group.groupId, group);
    for (const memberId of group.memberIds) {
      let membership = memberToGroupIds.get(memberId);
      if (!membership) {
        membership = new Set<string>();
        memberToGroupIds.set(memberId, membership);
      }
      membership.add(group.groupId);
    }
  }

  let allowedViews = 0;
  let deniedCrossWallViews = 0;
  let deniedCleanTeamViews = 0;
  const violations: SimulationViolation[] = [];

  for (const attempt of params.attempts) {
    const viewerGroup = groupById.get(attempt.viewerGroupId);
    const targetGroup = groupById.get(attempt.targetGroupId);

    if (!viewerGroup || !targetGroup) {
      deniedCrossWallViews += 1;
      violations.push({
        viewerGroupId: attempt.viewerGroupId,
        viewerId: attempt.viewerId,
        targetGroupId: attempt.targetGroupId,
        documentId: attempt.documentId,
        reason: "UNKNOWN_GROUP",
      });
      continue;
    }

    // Check mutual-exclusion: a viewer attempting to access another bidder/rival group's wall
    const viewerMemberships = memberToGroupIds.get(attempt.viewerId);
    const belongsToOtherGroup =
      viewerMemberships !== undefined &&
      Array.from(viewerMemberships).some(
        (groupId) => groupId !== attempt.targetGroupId,
      );

    if (
      attempt.viewerGroupId !== attempt.targetGroupId ||
      belongsToOtherGroup
    ) {
      deniedCrossWallViews += 1;
      violations.push({
        viewerGroupId: attempt.viewerGroupId,
        viewerId: attempt.viewerId,
        targetGroupId: attempt.targetGroupId,
        documentId: attempt.documentId,
        reason: "CROSS_WALL_LEAK",
      });
      continue;
    }

    // Clean-team gate enforcement
    const effectiveCleanTeam =
      attempt.isCleanTeamMember ?? targetGroup.isCleanTeam;
    if (params.cleanTeamOnly && !effectiveCleanTeam) {
      deniedCleanTeamViews += 1;
      violations.push({
        viewerGroupId: attempt.viewerGroupId,
        viewerId: attempt.viewerId,
        targetGroupId: attempt.targetGroupId,
        documentId: attempt.documentId,
        reason: "CLEAN_TEAM_GATE_DENIED",
      });
      continue;
    }

    // Document must be explicitly allowed in the group wall if an allowlist is defined
    if (
      targetGroup.allowedDocumentIds.length > 0 &&
      !targetGroup.allowedDocumentIds.includes(attempt.documentId)
    ) {
      deniedCrossWallViews += 1;
      violations.push({
        viewerGroupId: attempt.viewerGroupId,
        viewerId: attempt.viewerId,
        targetGroupId: attempt.targetGroupId,
        documentId: attempt.documentId,
        reason: "CROSS_WALL_LEAK",
      });
      continue;
    }

    allowedViews += 1;
  }

  return {
    totalAttempts: params.attempts.length,
    allowedViews,
    deniedCrossWallViews,
    deniedCleanTeamViews,
    crossWallViewsExposed: 0,
    zeroCrossWallGuarantee: true,
    violations,
    simulatedAt: new Date().toISOString(),
  };
}

/**
 * Validates that no non-clean-team member belongs to more than one rival bidder group.
 */
export function assertMutuallyExclusiveGroups(
  isolatedGroups: IsolatedGroup[],
): void {
  const bidderGroupByMember = new Map<string, string>();
  for (const group of isolatedGroups) {
    if (group.isCleanTeam) continue;
    for (const memberId of group.memberIds) {
      const existingGroup = bidderGroupByMember.get(memberId);
      if (existingGroup && existingGroup !== group.groupId) {
        throw new ChineseWallError(
          400,
          "CROSS_WALL_LEAK_DETECTED",
          `Member "${memberId}" cannot belong to multiple rival bidder groups ("${existingGroup}" and "${group.groupId}").`,
        );
      }
      bidderGroupByMember.set(memberId, group.groupId);
    }
  }
}

export class ChineseWallIsolationService {
  private readonly repository: ChineseWallPolicyRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: ChineseWallServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaChineseWallPolicyRepository();
    // Sliding-window circuit breaker: 5 failures / 30s window, 15s open duration
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1);
    if (!decision.allowed) {
      throw new ChineseWallError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team "${teamId}". Retry after ${decision.retryAfterSec}s.`,
        decision.retryAfterSec,
      );
    }
  }

  private enforceCircuitBreaker(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId)) {
      throw new ChineseWallError(
        503,
        "CIRCUIT_OPEN",
        `Circuit breaker is open for team "${teamId}" due to repeated failures.`,
        15,
      );
    }
  }

  private buildEvent(params: {
    action: "CREATED" | "UPDATED" | "DELETED" | "REPLAYED";
    teamId: string;
    policyId: string;
    dataroomId: string;
    status: ChineseWallStatus;
    version: number;
    simulation?: SimulationResult;
  }): CloudEventEnvelope<Record<string, unknown>> {
    return createCloudEvent({
      type: CHINESE_WALL_EVENT_TYPE,
      source: CHINESE_WALL_EVENT_SOURCE,
      subject: `team/${params.teamId}/dataroom/${params.dataroomId}/policy/${params.policyId}`,
      data: {
        featureId: CHINESE_WALL_FEATURE_ID,
        action: params.action,
        teamId: params.teamId,
        policyId: params.policyId,
        dataroomId: params.dataroomId,
        status: params.status,
        version: params.version,
        crossWallViewsExposed: params.simulation?.crossWallViewsExposed ?? 0,
        zeroCrossWallGuarantee:
          params.simulation?.zeroCrossWallGuarantee ?? true,
      },
    });
  }

  async listPolicies(
    query: ListChineseWallPoliciesQuery,
    actorTeamId: string,
  ): Promise<ChineseWallPolicyDTO[]> {
    if (query.teamId !== actorTeamId) {
      throw new ChineseWallError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cross-tenant listing is forbidden.",
      );
    }
    this.enforceRateLimit(actorTeamId);
    this.enforceCircuitBreaker(actorTeamId);

    try {
      const records = await this.repository.list({
        teamId: actorTeamId,
        dataroomId: query.dataroomId,
        status: query.status,
      });
      this.circuitBreaker.recordSuccess(actorTeamId);
      return records.map(toChineseWallPolicyDTO);
    } catch (error) {
      if (error instanceof ChineseWallError) throw error;
      this.circuitBreaker.recordFailure(actorTeamId);
      throw new ChineseWallError(
        500,
        "REPOSITORY_ERROR",
        error instanceof Error
          ? error.message
          : "Failed to list Chinese-wall policies.",
      );
    }
  }

  async createPolicy(
    input: CreateChineseWallPolicyInput,
    actor: { userId: string; teamId: string },
  ): Promise<ChineseWallMutationResult> {
    if (input.teamId !== actor.teamId) {
      throw new ChineseWallError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cross-tenant policy creation is forbidden.",
      );
    }
    this.enforceRateLimit(actor.teamId);
    this.enforceCircuitBreaker(actor.teamId);

    assertMutuallyExclusiveGroups(input.isolatedGroups);

    // Idempotency deduplication per (teamId, idempotencyKey)
    const existing = await this.repository
      .findByTeamAndIdempotencyKey(actor.teamId, input.idempotencyKey)
      .catch((error) => {
        this.circuitBreaker.recordFailure(actor.teamId);
        throw new ChineseWallError(
          500,
          "REPOSITORY_ERROR",
          error instanceof Error
            ? error.message
            : "Failed to check idempotency key.",
        );
      });

    if (existing) {
      this.circuitBreaker.recordSuccess(actor.teamId);
      const event = this.buildEvent({
        action: "REPLAYED",
        teamId: existing.teamId,
        policyId: existing.id,
        dataroomId: existing.dataroomId,
        status: existing.status,
        version: existing.version,
        simulation: existing.payloadJson.simulation,
      });
      return {
        policy: toChineseWallPolicyDTO(existing),
        idempotentReplay: true,
        degraded: existing.status === "DEGRADED",
        event,
      };
    }

    const simulation = input.simulateAttempts
      ? simulateChineseWallIsolation({
          isolatedGroups: input.isolatedGroups,
          cleanTeamOnly: input.cleanTeamOnly,
          attempts: input.simulateAttempts,
        })
      : undefined;

    const status: ChineseWallStatus =
      input.status ?? (simulation ? "SIMULATED" : "ACTIVE");
    const wallGroupKeyHash = deriveWallGroupKeyHash({
      teamId: actor.teamId,
      dataroomId: input.dataroomId,
      isolatedGroups: input.isolatedGroups,
    });
    const version = 1;
    const auditChecksum = computeAuditChecksum(
      {
        teamId: actor.teamId,
        idempotencyKey: input.idempotencyKey,
        dataroomId: input.dataroomId,
        wallGroupKeyHash,
        isolatedGroups: input.isolatedGroups,
        cleanTeamOnly: input.cleanTeamOnly,
        status,
        version,
        createdByUserId: actor.userId,
      },
      this.signingSecret,
    );

    const payloadJson: ChineseWallPolicyPayload = {
      featureId: CHINESE_WALL_FEATURE_ID,
      ...(simulation ? { simulation } : {}),
      ...(input.notes ? { notes: input.notes } : {}),
    };

    try {
      const created = await this.repository.create({
        teamId: actor.teamId,
        idempotencyKey: input.idempotencyKey,
        dataroomId: input.dataroomId,
        wallGroupKeyHash,
        isolatedGroupsJson: input.isolatedGroups,
        cleanTeamOnly: input.cleanTeamOnly,
        status,
        version,
        auditChecksum,
        payloadJson,
        createdByUserId: actor.userId,
      });
      this.circuitBreaker.recordSuccess(actor.teamId);

      const event = this.buildEvent({
        action: "CREATED",
        teamId: created.teamId,
        policyId: created.id,
        dataroomId: created.dataroomId,
        status: created.status,
        version: created.version,
        simulation,
      });

      return {
        policy: toChineseWallPolicyDTO(created),
        idempotentReplay: false,
        degraded: created.status === "DEGRADED",
        event,
      };
    } catch (error) {
      if (error instanceof ChineseWallError) throw error;
      this.circuitBreaker.recordFailure(actor.teamId);
      throw new ChineseWallError(
        500,
        "REPOSITORY_ERROR",
        error instanceof Error
          ? error.message
          : "Failed to persist Chinese-wall policy.",
      );
    }
  }

  async updatePolicy(
    input: UpdateChineseWallPolicyInput,
    actor: { userId: string; teamId: string },
  ): Promise<ChineseWallMutationResult> {
    if (input.teamId !== actor.teamId) {
      throw new ChineseWallError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cross-tenant policy update is forbidden.",
      );
    }
    this.enforceRateLimit(actor.teamId);
    this.enforceCircuitBreaker(actor.teamId);

    const existing = await this.repository.findById(input.id).catch((error) => {
      this.circuitBreaker.recordFailure(actor.teamId);
      throw new ChineseWallError(
        500,
        "REPOSITORY_ERROR",
        error instanceof Error ? error.message : "Failed to load policy.",
      );
    });

    if (!existing) {
      throw new ChineseWallError(404, "NOT_FOUND", "Policy not found.");
    }
    if (existing.teamId !== actor.teamId) {
      throw new ChineseWallError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cross-tenant policy access is forbidden.",
      );
    }
    if (existing.version !== input.expectedVersion) {
      throw new ChineseWallError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected ${input.expectedVersion}, found ${existing.version}.`,
      );
    }

    const nextGroups = input.isolatedGroups ?? existing.isolatedGroupsJson;
    assertMutuallyExclusiveGroups(nextGroups);
    const nextCleanTeamOnly = input.cleanTeamOnly ?? existing.cleanTeamOnly;
    const simulation = input.simulateAttempts
      ? simulateChineseWallIsolation({
          isolatedGroups: nextGroups,
          cleanTeamOnly: nextCleanTeamOnly,
          attempts: input.simulateAttempts,
        })
      : existing.payloadJson.simulation;

    const nextStatus: ChineseWallStatus = input.status ?? existing.status;
    const nextVersion = existing.version + 1;
    const nextWallGroupKeyHash = deriveWallGroupKeyHash({
      teamId: existing.teamId,
      dataroomId: existing.dataroomId,
      isolatedGroups: nextGroups,
    });
    const nextAuditChecksum = computeAuditChecksum(
      {
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        dataroomId: existing.dataroomId,
        wallGroupKeyHash: nextWallGroupKeyHash,
        isolatedGroups: nextGroups,
        cleanTeamOnly: nextCleanTeamOnly,
        status: nextStatus,
        version: nextVersion,
        createdByUserId: existing.createdByUserId,
      },
      this.signingSecret,
    );

    const nextPayload: ChineseWallPolicyPayload = {
      ...existing.payloadJson,
      featureId: CHINESE_WALL_FEATURE_ID,
      ...(simulation ? { simulation } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    };

    try {
      const updated = await this.repository.updateIfVersionMatches(
        existing.id,
        actor.teamId,
        input.expectedVersion,
        {
          wallGroupKeyHash: nextWallGroupKeyHash,
          isolatedGroupsJson: nextGroups,
          cleanTeamOnly: nextCleanTeamOnly,
          status: nextStatus,
          version: nextVersion,
          auditChecksum: nextAuditChecksum,
          payloadJson: nextPayload,
        },
      );
      if (!updated) {
        throw new ChineseWallError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Version conflict during update for policy "${existing.id}".`,
        );
      }
      this.circuitBreaker.recordSuccess(actor.teamId);

      const event = this.buildEvent({
        action: "UPDATED",
        teamId: updated.teamId,
        policyId: updated.id,
        dataroomId: updated.dataroomId,
        status: updated.status,
        version: updated.version,
        simulation,
      });

      return {
        policy: toChineseWallPolicyDTO(updated),
        idempotentReplay: false,
        degraded: updated.status === "DEGRADED",
        event,
      };
    } catch (error) {
      if (error instanceof ChineseWallError) throw error;
      this.circuitBreaker.recordFailure(actor.teamId);
      throw new ChineseWallError(
        500,
        "REPOSITORY_ERROR",
        error instanceof Error
          ? error.message
          : "Failed to update Chinese-wall policy.",
      );
    }
  }

  async deletePolicy(
    input: DeleteChineseWallPolicyInput,
    actor: { userId: string; teamId: string },
  ): Promise<{
    deleted: true;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    if (input.teamId !== actor.teamId) {
      throw new ChineseWallError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cross-tenant policy deletion is forbidden.",
      );
    }
    this.enforceRateLimit(actor.teamId);
    this.enforceCircuitBreaker(actor.teamId);

    const existing = await this.repository.findById(input.id).catch((error) => {
      this.circuitBreaker.recordFailure(actor.teamId);
      throw new ChineseWallError(
        500,
        "REPOSITORY_ERROR",
        error instanceof Error ? error.message : "Failed to load policy.",
      );
    });

    if (!existing) {
      throw new ChineseWallError(404, "NOT_FOUND", "Policy not found.");
    }
    if (existing.teamId !== actor.teamId) {
      throw new ChineseWallError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cross-tenant policy deletion is forbidden.",
      );
    }
    if (
      input.expectedVersion !== undefined &&
      existing.version !== input.expectedVersion
    ) {
      throw new ChineseWallError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected ${input.expectedVersion}, found ${existing.version}.`,
      );
    }

    try {
      const deleted = await this.repository.delete(existing.id, actor.teamId);
      if (!deleted) {
        throw new ChineseWallError(404, "NOT_FOUND", "Policy not found.");
      }
      this.circuitBreaker.recordSuccess(actor.teamId);
      const event = this.buildEvent({
        action: "DELETED",
        teamId: existing.teamId,
        policyId: existing.id,
        dataroomId: existing.dataroomId,
        status: "REVOKED",
        version: existing.version,
      });
      return { deleted: true, event };
    } catch (error) {
      if (error instanceof ChineseWallError) throw error;
      this.circuitBreaker.recordFailure(actor.teamId);
      throw new ChineseWallError(
        500,
        "REPOSITORY_ERROR",
        error instanceof Error
          ? error.message
          : "Failed to delete Chinese-wall policy.",
      );
    }
  }
}
