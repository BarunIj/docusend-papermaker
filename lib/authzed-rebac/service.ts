import {
  createCloudEvent,
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type SseProgressFrame,
} from "@/lib/api/v2/docusend-env";
import { computeIncidentAuditChecksum } from "./crypto";
import {
  PrismaAuthzedRebacRepository,
  type AuthzedRebacRepository,
} from "./repository";
import {
  AUTHZED_CLOUDEVENT_SOURCE,
  AUTHZED_CLOUDEVENT_TYPE,
  AuthzedRebacError,
  type AuthzedActorContext,
  type AuthzedCloudEvent,
  type AuthzedCloudEventData,
  type AuthzedIncidentStatus,
  type AuthzedReliabilityIncidentRecord,
  type AuthzedReliabilityIncidentWithOutbox,
  type CreateAuthzedIncidentInput,
  type CreateAuthzedIncidentResult,
  type DeleteAuthzedIncidentInput,
  type DeleteAuthzedIncidentResult,
  type IsolationDecision,
  type ListAuthzedIncidentsQuery,
  type OutboxReplayResult,
  type UpdateAuthzedIncidentInput,
  type UpdateAuthzedIncidentResult,
  type ZedTokenConsistencyResult,
} from "./types";

const TENANT_PREFIX_PATTERN = /^(?:tenant|team):([^:]+):/i;

export function parseZedTokenRevision(zedToken: string): number {
  const trimmed = zedToken.trim();
  const numericSegments = trimmed.match(/\d+/g);
  if (!numericSegments || numericSegments.length === 0) {
    let hash = 0;
    for (let i = 0; i < trimmed.length; i += 1) {
      hash = (hash * 31 + trimmed.charCodeAt(i)) % 1_000_000_007;
    }
    return Math.abs(hash);
  }
  const lastSegment = numericSegments[numericSegments.length - 1];
  const parsed = Number.parseInt(lastSegment, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new AuthzedRebacError(
      400,
      "INVALID_ZED_TOKEN",
      `Unable to parse causal revision from ZedToken "${zedToken}".`,
    );
  }
  return parsed;
}

export function evaluateZedTokenConsistency(
  zedToken: string,
  minZedToken?: string,
  highWaterRevision?: number,
): ZedTokenConsistencyResult {
  const parsedRevision = parseZedTokenRevision(zedToken);
  const explicitMin = minZedToken ? parseZedTokenRevision(minZedToken) : null;
  const effectiveMin =
    explicitMin !== null && highWaterRevision !== undefined
      ? Math.max(explicitMin, highWaterRevision)
      : (explicitMin ?? highWaterRevision ?? null);

  if (effectiveMin !== null && parsedRevision < effectiveMin) {
    return {
      valid: false,
      zedToken,
      parsedRevision,
      minRequiredRevision: effectiveMin,
      reason: `ZedToken revision ${parsedRevision} trails required causal floor ${effectiveMin}.`,
    };
  }

  return {
    valid: true,
    zedToken,
    parsedRevision,
    minRequiredRevision: effectiveMin,
  };
}

export function extractEmbeddedTenantId(identifier: string): string | null {
  const match = TENANT_PREFIX_PATTERN.exec(identifier.trim());
  return match ? match[1] : null;
}

export function enforceTenantIsolation(
  actor: AuthzedActorContext,
  requestedTeamId: string,
  objectId?: string,
  subjectId?: string,
): void {
  if (!actor.userId || !actor.teamId) {
    throw new AuthzedRebacError(
      401,
      "UNAUTHORIZED",
      "Authenticated user and tenant context are required.",
    );
  }
  if (actor.teamId !== requestedTeamId) {
    throw new AuthzedRebacError(
      403,
      "TENANT_ISOLATION_VIOLATION",
      `Cross-tenant access denied: actor tenant "${actor.teamId}" cannot access tenant "${requestedTeamId}".`,
      { details: { actorTeamId: actor.teamId, requestedTeamId } },
    );
  }
  if (objectId) {
    const objectTenant = extractEmbeddedTenantId(objectId);
    if (objectTenant && objectTenant !== actor.teamId) {
      throw new AuthzedRebacError(
        403,
        "CROSS_TENANT_OBJECT_ACCESS",
        `Tenant isolation violation: object "${objectId}" belongs to tenant "${objectTenant}", not "${actor.teamId}".`,
        { details: { actorTeamId: actor.teamId, objectTenant, objectId } },
      );
    }
  }
  if (subjectId) {
    const subjectTenant = extractEmbeddedTenantId(subjectId);
    if (subjectTenant && subjectTenant !== actor.teamId) {
      throw new AuthzedRebacError(
        403,
        "CROSS_TENANT_SUBJECT_ACCESS",
        `Tenant isolation violation: subject "${subjectId}" belongs to tenant "${subjectTenant}", not "${actor.teamId}".`,
        { details: { actorTeamId: actor.teamId, subjectTenant, subjectId } },
      );
    }
  }
}

export function buildAuthzedCloudEvent(
  incident: AuthzedReliabilityIncidentRecord,
  action: AuthzedCloudEventData["action"],
): AuthzedCloudEvent {
  return createCloudEvent<AuthzedCloudEventData>({
    type: AUTHZED_CLOUDEVENT_TYPE,
    source: AUTHZED_CLOUDEVENT_SOURCE,
    subject: `${incident.teamId}/${incident.objectType}/${incident.objectId}`,
    data: {
      incidentId: incident.id,
      teamId: incident.teamId,
      idempotencyKey: incident.idempotencyKey,
      zedToken: incident.zedToken,
      objectType: incident.objectType,
      objectId: incident.objectId,
      subjectId: incident.subjectId,
      relation: incident.relation,
      isolationDecision: incident.isolationDecision,
      status: incident.status,
      version: incident.version,
      auditChecksum: incident.auditChecksum,
      action,
    },
  });
}

export function buildSseProgressFrames(params: {
  stage: string;
  teamId: string;
  cloudEvent?: AuthzedCloudEvent;
  summary: Record<string, unknown>;
}): SseProgressFrame[] {
  const frames: SseProgressFrame[] = [
    {
      event: "progress",
      data: {
        stage: params.stage,
        teamId: params.teamId,
        timestamp: new Date().toISOString(),
      },
    },
  ];
  if (params.cloudEvent) {
    frames.push({
      event: "cloudevent",
      data: params.cloudEvent as unknown as Record<string, unknown>,
    });
  }
  frames.push({
    event: "complete",
    data: params.summary,
  });
  return frames;
}

export type OutboxEventDispatcher = (
  event: AuthzedCloudEvent,
) => Promise<void> | void;

export interface AuthzedRebacServiceOptions {
  repository?: AuthzedRebacRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  dispatcher?: OutboxEventDispatcher;
}

export class AuthzedRebacService {
  public readonly repository: AuthzedRebacRepository;
  public readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  public readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly dispatcher?: OutboxEventDispatcher;
  private readonly highWaterByTenant = new Map<string, number>();

  constructor(options: AuthzedRebacServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaAuthzedRebacRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.dispatcher = options.dispatcher;
  }

  private enforceGuardsWithRetryAfter(teamId: string): void {
    const rate = this.rateLimiter.consume(teamId, 1);
    if (!rate.allowed) {
      throw new AuthzedRebacError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for tenant "${teamId}". Retry after ${rate.retryAfterSec}s.`,
        {
          details: { teamId, remaining: rate.remaining },
          retryAfterSec: rate.retryAfterSec,
        },
      );
    }
    if (this.circuitBreaker.isOpen(teamId)) {
      throw new AuthzedRebacError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        `Circuit breaker is open for tenant "${teamId}" due to repeated upstream failures.`,
        {
          details: { teamId },
          retryAfterSec: 15,
        },
      );
    }
  }

  private async runProtected<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.enforceGuardsWithRetryAfter(teamId);
    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (
        error instanceof AuthzedRebacError ||
        error instanceof EnvConfigError
      ) {
        throw error;
      }
      const tripped = this.circuitBreaker.recordFailure(teamId);
      throw new AuthzedRebacError(
        503,
        tripped ? "CIRCUIT_BREAKER_OPEN" : "UPSTREAM_FAILURE",
        tripped
          ? `Circuit breaker tripped for tenant "${teamId}" after repeated failures.`
          : error instanceof Error
            ? error.message
            : "Authzed ReBAC persistence operation failed.",
        {
          details: { teamId, circuitTripped: tripped },
          retryAfterSec: tripped ? 15 : undefined,
        },
      );
    }
  }

  async createIncident(
    actor: AuthzedActorContext,
    input: CreateAuthzedIncidentInput,
  ): Promise<CreateAuthzedIncidentResult> {
    enforceTenantIsolation(
      actor,
      input.teamId,
      input.objectId,
      input.subjectId,
    );

    const highWater = this.highWaterByTenant.get(input.teamId);
    const consistency = evaluateZedTokenConsistency(
      input.zedToken,
      input.minZedToken,
      highWater,
    );

    if (!consistency.valid) {
      throw new AuthzedRebacError(
        409,
        "ZEDTOKEN_CAUSAL_CONFLICT",
        consistency.reason ?? "ZedToken failed causal consistency check.",
        { details: { consistency } },
      );
    }

    return this.runProtected(input.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        const cloudEvent = buildAuthzedCloudEvent(existing, "CREATED");
        return {
          incident: existing,
          idempotentReplay: true,
          cloudEvent,
          consistency,
        };
      }

      const isolationDecision: IsolationDecision =
        input.isolationDecision ?? "ALLOW";
      const status: AuthzedIncidentStatus =
        input.status ??
        (isolationDecision === "DENY"
          ? "ISOLATION_VIOLATION"
          : isolationDecision === "QUARANTINE"
            ? "QUARANTINED"
            : "VERIFIED");
      const payloadJson = input.payloadJson ?? {};

      const auditChecksum = computeIncidentAuditChecksum({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        zedToken: input.zedToken,
        objectType: input.objectType,
        objectId: input.objectId,
        subjectId: input.subjectId,
        relation: input.relation,
        isolationDecision,
        status,
        version: 1,
        payloadJson,
      });

      const outboxEnvelope = createCloudEvent<AuthzedCloudEventData>({
        type: AUTHZED_CLOUDEVENT_TYPE,
        source: AUTHZED_CLOUDEVENT_SOURCE,
        subject: `${input.teamId}/${input.objectType}/${input.objectId}`,
        data: {
          incidentId: "pending",
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          zedToken: input.zedToken,
          objectType: input.objectType,
          objectId: input.objectId,
          subjectId: input.subjectId,
          relation: input.relation,
          isolationDecision,
          status,
          version: 1,
          auditChecksum,
          action: "CREATED",
        },
      });

      const created = await this.repository.createIncidentWithOutbox({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        zedToken: input.zedToken,
        objectType: input.objectType,
        objectId: input.objectId,
        subjectId: input.subjectId,
        relation: input.relation,
        isolationDecision,
        status,
        auditChecksum,
        payloadJson,
        createdByUserId: actor.userId,
        outboxEvent: {
          eventType: AUTHZED_CLOUDEVENT_TYPE,
          payloadJson: outboxEnvelope as unknown as Record<string, unknown>,
        },
      });

      const prevHigh = this.highWaterByTenant.get(input.teamId) ?? 0;
      if (consistency.parsedRevision > prevHigh) {
        this.highWaterByTenant.set(input.teamId, consistency.parsedRevision);
      }

      const cloudEvent = buildAuthzedCloudEvent(created, "CREATED");
      return {
        incident: created,
        idempotentReplay: false,
        cloudEvent,
        consistency,
      };
    });
  }

  async listIncidents(
    actor: AuthzedActorContext,
    query: ListAuthzedIncidentsQuery,
  ): Promise<AuthzedReliabilityIncidentWithOutbox[]> {
    enforceTenantIsolation(actor, query.teamId, undefined, query.subjectId);
    return this.runProtected(query.teamId, () =>
      this.repository.listByTeam(query.teamId, {
        status: query.status,
        objectType: query.objectType,
        subjectId: query.subjectId,
        limit: query.limit,
        cursor: query.cursor,
      }),
    );
  }

  async getIncident(
    actor: AuthzedActorContext,
    teamId: string,
    id: string,
  ): Promise<AuthzedReliabilityIncidentWithOutbox> {
    enforceTenantIsolation(actor, teamId);
    return this.runProtected(teamId, async () => {
      const incident = await this.repository.findById(teamId, id);
      if (!incident) {
        throw new AuthzedRebacError(
          404,
          "INCIDENT_NOT_FOUND",
          `Authzed ReBAC incident "${id}" was not found for tenant "${teamId}".`,
        );
      }
      return incident;
    });
  }

  async updateIncident(
    actor: AuthzedActorContext,
    input: UpdateAuthzedIncidentInput,
  ): Promise<UpdateAuthzedIncidentResult> {
    enforceTenantIsolation(actor, input.teamId);

    let consistency: ZedTokenConsistencyResult | undefined;
    if (input.zedToken) {
      const highWater = this.highWaterByTenant.get(input.teamId);
      consistency = evaluateZedTokenConsistency(
        input.zedToken,
        input.minZedToken,
        highWater,
      );
      if (!consistency.valid) {
        throw new AuthzedRebacError(
          409,
          "ZEDTOKEN_CAUSAL_CONFLICT",
          consistency.reason ?? "ZedToken failed causal consistency check.",
          { details: { consistency } },
        );
      }
    }

    return this.runProtected(input.teamId, async () => {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new AuthzedRebacError(
          404,
          "INCIDENT_NOT_FOUND",
          `Authzed ReBAC incident "${input.id}" was not found for tenant "${input.teamId}".`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new AuthzedRebacError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Version conflict for incident "${input.id}": expected ${input.expectedVersion}, actual ${existing.version}.`,
          {
            details: {
              id: input.id,
              expectedVersion: input.expectedVersion,
              currentVersion: existing.version,
            },
          },
        );
      }

      const nextVersion = existing.version + 1;
      const nextZedToken = input.zedToken ?? existing.zedToken;
      const nextDecision =
        input.isolationDecision ?? existing.isolationDecision;
      const nextStatus = input.status ?? existing.status;
      const nextPayload = input.payloadJson ?? existing.payloadJson;

      const auditChecksum = computeIncidentAuditChecksum({
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        zedToken: nextZedToken,
        objectType: existing.objectType,
        objectId: existing.objectId,
        subjectId: existing.subjectId,
        relation: existing.relation,
        isolationDecision: nextDecision,
        status: nextStatus,
        version: nextVersion,
        payloadJson: nextPayload,
      });

      const outboxEnvelope = createCloudEvent<AuthzedCloudEventData>({
        type: AUTHZED_CLOUDEVENT_TYPE,
        source: AUTHZED_CLOUDEVENT_SOURCE,
        subject: `${existing.teamId}/${existing.objectType}/${existing.objectId}`,
        data: {
          incidentId: existing.id,
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          zedToken: nextZedToken,
          objectType: existing.objectType,
          objectId: existing.objectId,
          subjectId: existing.subjectId,
          relation: existing.relation,
          isolationDecision: nextDecision,
          status: nextStatus,
          version: nextVersion,
          auditChecksum,
          action: "UPDATED",
        },
      });

      const updated = await this.repository.updateWithOptimisticLock({
        id: input.id,
        teamId: input.teamId,
        expectedVersion: input.expectedVersion,
        zedToken: input.zedToken,
        isolationDecision: input.isolationDecision,
        status: input.status,
        auditChecksum,
        payloadJson: input.payloadJson,
        outboxEvent: {
          eventType: AUTHZED_CLOUDEVENT_TYPE,
          payloadJson: outboxEnvelope as unknown as Record<string, unknown>,
        },
      });

      if (updated.status === "NOT_FOUND") {
        throw new AuthzedRebacError(
          404,
          "INCIDENT_NOT_FOUND",
          `Authzed ReBAC incident "${input.id}" was not found for tenant "${input.teamId}".`,
        );
      }

      if (updated.status === "CONFLICT" || !updated.incident) {
        throw new AuthzedRebacError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Concurrent modification detected for incident "${input.id}".`,
          {
            details: {
              id: input.id,
              expectedVersion: input.expectedVersion,
              currentVersion: updated.currentVersion,
            },
          },
        );
      }

      if (consistency) {
        const prevHigh = this.highWaterByTenant.get(input.teamId) ?? 0;
        if (consistency.parsedRevision > prevHigh) {
          this.highWaterByTenant.set(input.teamId, consistency.parsedRevision);
        }
      }

      const cloudEvent = buildAuthzedCloudEvent(updated.incident, "UPDATED");
      return {
        incident: updated.incident,
        cloudEvent,
        consistency,
      };
    });
  }

  async deleteIncident(
    actor: AuthzedActorContext,
    input: DeleteAuthzedIncidentInput,
  ): Promise<DeleteAuthzedIncidentResult> {
    enforceTenantIsolation(actor, input.teamId);

    return this.runProtected(input.teamId, async () => {
      const deleted = await this.repository.deleteCascade(
        input.teamId,
        input.id,
      );
      if (!deleted.deleted || !deleted.deletedIncident) {
        throw new AuthzedRebacError(
          404,
          "INCIDENT_NOT_FOUND",
          `Authzed ReBAC incident "${input.id}" was not found for tenant "${input.teamId}".`,
        );
      }

      const cloudEvent = buildAuthzedCloudEvent(
        deleted.deletedIncident,
        "DELETED",
      );

      return {
        id: input.id,
        teamId: input.teamId,
        deleted: true,
        deletedOutboxCount: deleted.deletedOutboxCount,
        cloudEvent,
      };
    });
  }

  async replayPendingOutbox(
    actor: AuthzedActorContext,
    teamId: string,
    limit = 50,
  ): Promise<OutboxReplayResult> {
    enforceTenantIsolation(actor, teamId);

    return this.runProtected(teamId, async () => {
      const pending = await this.repository.listPendingOutboxEvents(
        teamId,
        limit,
      );
      if (pending.length === 0) {
        return {
          teamId,
          replayedCount: 0,
          deliveredIds: [],
          events: [],
        };
      }

      const events: AuthzedCloudEvent[] = [];
      const deliveredIds: string[] = [];

      for (const row of pending) {
        const incident = await this.repository.findById(teamId, row.incidentId);
        const envelope: AuthzedCloudEvent = incident
          ? buildAuthzedCloudEvent(incident, "REPLAYED")
          : createCloudEvent<AuthzedCloudEventData>({
              type: AUTHZED_CLOUDEVENT_TYPE,
              source: AUTHZED_CLOUDEVENT_SOURCE,
              subject: `${teamId}/incident/${row.incidentId}`,
              data: {
                incidentId: row.incidentId,
                teamId,
                idempotencyKey: String(
                  (row.payloadJson as Record<string, unknown>).idempotencyKey ??
                    row.id,
                ),
                zedToken: String(
                  (row.payloadJson as Record<string, unknown>).zedToken ??
                    "zed_0",
                ),
                objectType: String(
                  (row.payloadJson as Record<string, unknown>).objectType ??
                    "document",
                ),
                objectId: String(
                  (row.payloadJson as Record<string, unknown>).objectId ??
                    row.incidentId,
                ),
                subjectId: String(
                  (row.payloadJson as Record<string, unknown>).subjectId ??
                    actor.userId,
                ),
                relation: String(
                  (row.payloadJson as Record<string, unknown>).relation ??
                    "view",
                ),
                isolationDecision: "ALLOW",
                status: "VERIFIED",
                version: 1,
                auditChecksum: String(
                  (row.payloadJson as Record<string, unknown>).auditChecksum ??
                    "",
                ),
                action: "REPLAYED",
              },
            });

        if (this.dispatcher) {
          await this.dispatcher(envelope);
        }
        events.push(envelope);
        deliveredIds.push(row.id);
      }

      await this.repository.markOutboxDelivered(
        teamId,
        deliveredIds,
        new Date(),
      );

      return {
        teamId,
        replayedCount: deliveredIds.length,
        deliveredIds,
        events,
      };
    });
  }

  resetTenantState(teamId?: string): void {
    this.circuitBreaker.reset(teamId);
    this.rateLimiter.reset(teamId);
    if (teamId) {
      this.highWaterByTenant.delete(teamId);
    } else {
      this.highWaterByTenant.clear();
    }
  }
}
