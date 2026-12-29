import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";
import { computeWebWorkspaceAuditChecksum } from "./crypto";
import {
  PrismaWebWorkspaceRepository,
  type WebWorkspaceRepository,
} from "./repository";
import {
  WEB_WORKSPACE_EVENT_SOURCE,
  WEB_WORKSPACE_EVENT_TYPE,
  WEB_WORKSPACE_FEATURE_ID,
  WEB_WORKSPACE_LCP_SLA_MS,
  type CreateWebWorkspaceInput,
  type DeleteWebWorkspaceInput,
  type LcpSlaEvaluation,
  type UpdateWebWorkspaceInput,
  type WebWorkspaceCloudEvent,
  type WebWorkspaceDeleteResult,
  type WebWorkspaceListResult,
  type WebWorkspaceMutationResult,
  type WebWorkspaceSessionRecord,
  type WebWorkspaceStatus,
} from "./types";

export class WebWorkspaceServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "WebWorkspaceServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

export function evaluateLcpSla(
  lcpMs: number,
  thresholdMs: number = WEB_WORKSPACE_LCP_SLA_MS,
): LcpSlaEvaluation {
  const withinSla = lcpMs < thresholdMs;
  return {
    lcpMs,
    thresholdMs,
    withinSla,
    rating: withinSla ? "GOOD" : "DEGRADED",
  };
}

function buildWorkspaceEvent(
  action: "CREATED" | "UPDATED" | "DELETED",
  session: WebWorkspaceSessionRecord,
  sla: LcpSlaEvaluation,
): WebWorkspaceCloudEvent {
  return createCloudEvent({
    type: WEB_WORKSPACE_EVENT_TYPE,
    source: WEB_WORKSPACE_EVENT_SOURCE,
    subject: `${session.teamId}:${session.id}`,
    data: {
      featureId: WEB_WORKSPACE_FEATURE_ID,
      action,
      sessionId: session.id,
      teamId: session.teamId,
      userId: session.userId,
      status: session.status,
      version: session.version,
      onboardingDone: session.onboardingDone,
      lcpMs: session.lcpMs,
      lcpWithinSla: sla.withinSla,
      auditChecksum: session.auditChecksum,
    },
  });
}

export interface WebWorkspaceServiceOptions {
  repository?: WebWorkspaceRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  lcpSlaThresholdMs?: number;
  now?: () => number;
}

export class WebWorkspaceService {
  private readonly repository: WebWorkspaceRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly lcpSlaThresholdMs: number;
  private readonly now: () => number;

  constructor(options: WebWorkspaceServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaWebWorkspaceRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.lcpSlaThresholdMs =
      options.lcpSlaThresholdMs ?? WEB_WORKSPACE_LCP_SLA_MS;
    this.now = options.now ?? (() => Date.now());
  }

  private enforceResilience(teamId: string): void {
    const nowMs = this.now();
    const rate = this.rateLimiter.consume(teamId, 1, nowMs);
    if (!rate.allowed) {
      throw new WebWorkspaceServiceError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team ${teamId}. Retry after ${rate.retryAfterSec}s.`,
        rate.retryAfterSec,
      );
    }
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new WebWorkspaceServiceError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        `Workspace service circuit breaker is open for team ${teamId}.`,
        15,
      );
    }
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
      if (error instanceof WebWorkspaceServiceError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw error;
    }
  }

  async listSessions(
    teamId: string,
    filters?: { userId?: string; status?: WebWorkspaceStatus },
  ): Promise<WebWorkspaceListResult> {
    this.enforceResilience(teamId);
    const sessions = await this.runWithCircuitBreaker(teamId, () =>
      this.repository.listByTeam(teamId, filters),
    );
    const degraded = sessions.some(
      (s) =>
        s.status === "DEGRADED" ||
        !evaluateLcpSla(s.lcpMs, this.lcpSlaThresholdMs).withinSla,
    );
    return {
      sessions,
      degraded,
      slaThresholdMs: this.lcpSlaThresholdMs,
    };
  }

  async getSession(
    teamId: string,
    id: string,
  ): Promise<WebWorkspaceSessionRecord> {
    this.enforceResilience(teamId);
    const record = await this.runWithCircuitBreaker(teamId, () =>
      this.repository.findById(teamId, id),
    );
    if (!record || record.teamId !== teamId) {
      throw new WebWorkspaceServiceError(
        404,
        "SESSION_NOT_FOUND",
        `Web workspace session ${id} not found for team ${teamId}.`,
      );
    }
    return record;
  }

  async createSession(
    input: CreateWebWorkspaceInput,
  ): Promise<WebWorkspaceMutationResult> {
    this.enforceResilience(input.teamId);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findByTeamAndIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      ),
    );
    if (existing) {
      const sla = evaluateLcpSla(existing.lcpMs, this.lcpSlaThresholdMs);
      return {
        session: existing,
        event: buildWorkspaceEvent("CREATED", existing, sla),
        sla,
        idempotentReplay: true,
      };
    }

    const lcpMs = input.lcpMs ?? 820;
    const sla = evaluateLcpSla(lcpMs, this.lcpSlaThresholdMs);
    const effectiveStatus: WebWorkspaceStatus =
      !sla.withinSla &&
      (input.status === undefined || input.status === "ACTIVE")
        ? "DEGRADED"
        : (input.status ?? "ACTIVE");
    const prefsJson = input.prefsJson ?? {};
    const payloadJson = input.payloadJson ?? {};
    const onboardingDone = input.onboardingDone ?? false;
    const version = 1;

    const auditChecksum = computeWebWorkspaceAuditChecksum(
      {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        userId: input.userId,
        status: effectiveStatus,
        version,
        onboardingDone,
        lcpMs,
        prefsJson,
        payloadJson,
      },
      this.signingSecret,
    );

    const created = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        userId: input.userId,
        prefsJson,
        onboardingDone,
        lcpMs,
        status: effectiveStatus,
        version,
        auditChecksum,
        payloadJson,
        createdByUserId: input.createdByUserId,
      }),
    );

    return {
      session: created,
      event: buildWorkspaceEvent("CREATED", created, sla),
      sla,
      idempotentReplay: false,
    };
  }

  async updateSession(
    input: UpdateWebWorkspaceInput,
  ): Promise<WebWorkspaceMutationResult> {
    this.enforceResilience(input.teamId);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findById(input.teamId, input.id),
    );
    if (!existing || existing.teamId !== input.teamId) {
      throw new WebWorkspaceServiceError(
        404,
        "SESSION_NOT_FOUND",
        `Web workspace session ${input.id} not found for team ${input.teamId}.`,
      );
    }
    if (existing.version !== input.expectedVersion) {
      throw new WebWorkspaceServiceError(
        409,
        "VERSION_CONFLICT",
        `Optimistic locking conflict: expected version ${input.expectedVersion}, actual version ${existing.version}.`,
      );
    }

    const nextLcpMs = input.lcpMs ?? existing.lcpMs;
    const sla = evaluateLcpSla(nextLcpMs, this.lcpSlaThresholdMs);
    const nextStatus: WebWorkspaceStatus =
      input.status ??
      (!sla.withinSla && existing.status === "ACTIVE"
        ? "DEGRADED"
        : existing.status);
    const nextPrefsJson = input.prefsJson ?? existing.prefsJson;
    const nextPayloadJson = input.payloadJson ?? existing.payloadJson;
    const nextOnboardingDone = input.onboardingDone ?? existing.onboardingDone;
    const nextVersion = existing.version + 1;

    const auditChecksum = computeWebWorkspaceAuditChecksum(
      {
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        userId: existing.userId,
        status: nextStatus,
        version: nextVersion,
        onboardingDone: nextOnboardingDone,
        lcpMs: nextLcpMs,
        prefsJson: nextPrefsJson,
        payloadJson: nextPayloadJson,
      },
      this.signingSecret,
    );

    const updated = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.updateWithVersion({
        teamId: input.teamId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        prefsJson: nextPrefsJson,
        onboardingDone: nextOnboardingDone,
        lcpMs: nextLcpMs,
        status: nextStatus,
        version: nextVersion,
        auditChecksum,
        payloadJson: nextPayloadJson,
      }),
    );

    if (!updated) {
      throw new WebWorkspaceServiceError(
        409,
        "VERSION_CONFLICT",
        `Optimistic locking conflict while updating session ${input.id}.`,
      );
    }

    return {
      session: updated,
      event: buildWorkspaceEvent("UPDATED", updated, sla),
      sla,
      idempotentReplay: false,
    };
  }

  async deleteSession(
    input: DeleteWebWorkspaceInput,
  ): Promise<WebWorkspaceDeleteResult> {
    this.enforceResilience(input.teamId);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findById(input.teamId, input.id),
    );
    if (!existing || existing.teamId !== input.teamId) {
      throw new WebWorkspaceServiceError(
        404,
        "SESSION_NOT_FOUND",
        `Web workspace session ${input.id} not found for team ${input.teamId}.`,
      );
    }

    const deleted = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.deleteById(input.teamId, input.id),
    );
    if (!deleted) {
      throw new WebWorkspaceServiceError(
        404,
        "SESSION_NOT_FOUND",
        `Web workspace session ${input.id} not found for team ${input.teamId}.`,
      );
    }

    const sla = evaluateLcpSla(existing.lcpMs, this.lcpSlaThresholdMs);
    return {
      deleted: true,
      id: existing.id,
      teamId: existing.teamId,
      event: buildWorkspaceEvent("DELETED", existing, sla),
    };
  }

  resetResilience(teamId?: string): void {
    this.circuitBreaker.reset(teamId);
    this.rateLimiter.reset(teamId);
  }
}
