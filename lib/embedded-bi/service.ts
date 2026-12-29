import { randomUUID } from "node:crypto";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";
import {
  computeAuditChecksum,
  hashEmbedToken,
  mintEmbedJwt,
  verifyEmbedJwt,
} from "./crypto";
import {
  PrismaEmbeddedBiRepository,
  type EmbeddedBiRepository,
} from "./repository";
import {
  createReportScheduleSchema,
  deleteReportScheduleSchema,
  listReportSchedulesQuerySchema,
  updateReportScheduleSchema,
} from "./schema";
import {
  EMBEDDED_BI_EVENT_SOURCE,
  EMBEDDED_BI_EVENT_TYPE,
  EMBEDDED_BI_FEATURE_ID,
  EmbeddedBiServiceError,
  serializeReportSchedule,
  type CreateReportScheduleInput,
  type DeleteReportScheduleInput,
  type ListReportSchedulesInput,
  type ReportScheduleActionResult,
  type ReportScheduleDTO,
  type UpdateReportScheduleInput,
  type VerifyEmbedTokenResult,
} from "./types";

export interface EmbeddedBiServiceOptions {
  repository?: EmbeddedBiRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  return code === "P2002";
}

export class EmbeddedBiService {
  private readonly repository: EmbeddedBiRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => number;

  constructor(options: EmbeddedBiServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaEmbeddedBiRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.now = options.now ?? (() => Date.now());
  }

  private enforceResilience(teamId: string): void {
    const nowMs = this.now();
    const rate = this.rateLimiter.consume(teamId, 1, nowMs);
    if (!rate.allowed) {
      throw new EmbeddedBiServiceError(
        429,
        "RATE_LIMIT_EXCEEDED",
        "Embedded BI request rate limit exceeded for team.",
        {
          retryAfterSec: rate.retryAfterSec,
          details: { remaining: rate.remaining },
        },
      );
    }

    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new EmbeddedBiServiceError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "Embedded BI service is temporarily degraded for this team.",
      );
    }
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (
        error instanceof EmbeddedBiServiceError &&
        error.httpStatus >= 400 &&
        error.httpStatus < 500
      ) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw error;
    }
  }

  async listSchedules(input: ListReportSchedulesInput): Promise<
    ReportScheduleActionResult<{
      items: ReportScheduleDTO[];
      count: number;
    }>
  > {
    const parsed = listReportSchedulesQuerySchema.parse(input);
    this.enforceResilience(parsed.teamId);

    const records = await this.runWithCircuitBreaker(parsed.teamId, () =>
      this.repository.listByTeam({
        teamId: parsed.teamId,
        status: parsed.status,
        dashboardSlug: parsed.dashboardSlug,
        limit: parsed.limit,
      }),
    );

    const items = records.map(serializeReportSchedule);
    const degraded = items.some((item) => item.status === "DEGRADED");

    const event = createCloudEvent({
      type: EMBEDDED_BI_EVENT_TYPE,
      source: EMBEDDED_BI_EVENT_SOURCE,
      subject: `team/${parsed.teamId}/schedules`,
      data: {
        featureId: EMBEDDED_BI_FEATURE_ID,
        action: "listed",
        teamId: parsed.teamId,
        count: items.length,
        degraded,
      },
    });

    return {
      featureId: EMBEDDED_BI_FEATURE_ID,
      data: {
        items,
        count: items.length,
      },
      degraded,
      event,
    };
  }

  async createSchedule(
    input: CreateReportScheduleInput,
    actorUserId: string,
  ): Promise<ReportScheduleActionResult<ReportScheduleDTO>> {
    const parsed = createReportScheduleSchema.parse(input);
    this.enforceResilience(parsed.teamId);

    const existing = await this.runWithCircuitBreaker(parsed.teamId, () =>
      this.repository.findByIdempotencyKey(
        parsed.teamId,
        parsed.idempotencyKey,
      ),
    );

    if (existing) {
      if (existing.teamId !== parsed.teamId) {
        throw new EmbeddedBiServiceError(
          403,
          "TENANT_ISOLATION_VIOLATION",
          "Schedule does not belong to the authenticated team.",
        );
      }
      const dto = serializeReportSchedule(existing);
      const event = createCloudEvent({
        type: EMBEDDED_BI_EVENT_TYPE,
        source: EMBEDDED_BI_EVENT_SOURCE,
        subject: `team/${parsed.teamId}/schedule/${existing.id}`,
        data: {
          featureId: EMBEDDED_BI_FEATURE_ID,
          action: "replayed",
          teamId: parsed.teamId,
          scheduleId: existing.id,
          idempotencyKey: existing.idempotencyKey,
          version: existing.version,
        },
      });
      return {
        featureId: EMBEDDED_BI_FEATURE_ID,
        data: dto,
        idempotentReplay: true,
        degraded: dto.status === "DEGRADED",
        event,
      };
    }

    const scheduleId = `rpt_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const minted = mintEmbedJwt({
      teamId: parsed.teamId,
      userId: actorUserId,
      scheduleId,
      dashboardSlug: parsed.dashboardSlug,
      ttlSeconds: parsed.jwtTtlSeconds,
      nowMs: this.now(),
      secret: this.signingSecret,
    });

    const auditChecksum = computeAuditChecksum(
      {
        teamId: parsed.teamId,
        idempotencyKey: parsed.idempotencyKey,
        dashboardSlug: parsed.dashboardSlug,
        cronExpression: parsed.cronExpression,
        jwtTtlSeconds: parsed.jwtTtlSeconds,
        embedTokenHash: minted.tokenHash,
        status: parsed.status,
        version: 1,
        payloadJson: parsed.payloadJson,
      },
      this.signingSecret,
    );

    let created;
    try {
      created = await this.runWithCircuitBreaker(parsed.teamId, () =>
        this.repository.create({
          id: scheduleId,
          teamId: parsed.teamId,
          idempotencyKey: parsed.idempotencyKey,
          dashboardSlug: parsed.dashboardSlug,
          cronExpression: parsed.cronExpression,
          jwtTtlSeconds: parsed.jwtTtlSeconds,
          embedTokenHash: minted.tokenHash,
          renderP95Ms: parsed.renderP95Ms,
          status: parsed.status,
          version: 1,
          auditChecksum,
          payloadJson: parsed.payloadJson,
          createdByUserId: actorUserId,
        }),
      );
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const raced = await this.repository.findByIdempotencyKey(
          parsed.teamId,
          parsed.idempotencyKey,
        );
        if (raced) {
          const dto = serializeReportSchedule(raced);
          const event = createCloudEvent({
            type: EMBEDDED_BI_EVENT_TYPE,
            source: EMBEDDED_BI_EVENT_SOURCE,
            subject: `team/${parsed.teamId}/schedule/${raced.id}`,
            data: {
              featureId: EMBEDDED_BI_FEATURE_ID,
              action: "replayed",
              teamId: parsed.teamId,
              scheduleId: raced.id,
              idempotencyKey: raced.idempotencyKey,
              version: raced.version,
            },
          });
          return {
            featureId: EMBEDDED_BI_FEATURE_ID,
            data: dto,
            idempotentReplay: true,
            degraded: dto.status === "DEGRADED",
            event,
          };
        }
      }
      throw error;
    }

    const dto = serializeReportSchedule(created);
    const event = createCloudEvent({
      type: EMBEDDED_BI_EVENT_TYPE,
      source: EMBEDDED_BI_EVENT_SOURCE,
      subject: `team/${parsed.teamId}/schedule/${created.id}`,
      data: {
        featureId: EMBEDDED_BI_FEATURE_ID,
        action: "created",
        teamId: parsed.teamId,
        scheduleId: created.id,
        dashboardSlug: created.dashboardSlug,
        status: created.status,
        jwtTtlSeconds: created.jwtTtlSeconds,
        version: created.version,
        actorUserId,
      },
    });

    return {
      featureId: EMBEDDED_BI_FEATURE_ID,
      data: dto,
      idempotentReplay: false,
      embedToken: minted.token,
      embedTokenExpiresAt: minted.expiresAt,
      degraded: dto.status === "DEGRADED",
      event,
    };
  }

  async updateSchedule(
    input: UpdateReportScheduleInput,
    actorUserId: string,
  ): Promise<ReportScheduleActionResult<ReportScheduleDTO>> {
    const parsed = updateReportScheduleSchema.parse(input);
    this.enforceResilience(parsed.teamId);

    const existing = await this.runWithCircuitBreaker(parsed.teamId, () =>
      this.repository.findById(parsed.teamId, parsed.id),
    );

    if (!existing) {
      throw new EmbeddedBiServiceError(
        404,
        "SCHEDULE_NOT_FOUND",
        "Report schedule not found for this team.",
      );
    }

    if (existing.teamId !== parsed.teamId) {
      throw new EmbeddedBiServiceError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Schedule does not belong to the authenticated team.",
      );
    }

    if (existing.version !== parsed.version) {
      throw new EmbeddedBiServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected version ${parsed.version}, but current version is ${existing.version}.`,
        {
          details: {
            expectedVersion: parsed.version,
            currentVersion: existing.version,
          },
        },
      );
    }

    const nextDashboardSlug = parsed.dashboardSlug ?? existing.dashboardSlug;
    const nextCronExpression = parsed.cronExpression ?? existing.cronExpression;
    const nextJwtTtlSeconds = parsed.jwtTtlSeconds ?? existing.jwtTtlSeconds;
    const nextRenderP95Ms = parsed.renderP95Ms ?? existing.renderP95Ms;
    const nextStatus = parsed.status ?? existing.status;
    const nextPayloadJson = parsed.payloadJson ?? existing.payloadJson;

    let nextEmbedTokenHash = existing.embedTokenHash;
    let mintedToken: string | undefined;
    let mintedExpiresAt: string | undefined;

    if (nextStatus === "REVOKED") {
      nextEmbedTokenHash = hashEmbedToken(
        `revoked:${existing.id}:${randomUUID()}`,
      );
    } else if (
      parsed.rotateEmbedToken ||
      parsed.jwtTtlSeconds !== undefined ||
      parsed.dashboardSlug !== undefined
    ) {
      const minted = mintEmbedJwt({
        teamId: parsed.teamId,
        userId: actorUserId,
        scheduleId: existing.id,
        dashboardSlug: nextDashboardSlug,
        ttlSeconds: nextJwtTtlSeconds,
        nowMs: this.now(),
        secret: this.signingSecret,
      });
      nextEmbedTokenHash = minted.tokenHash;
      mintedToken = minted.token;
      mintedExpiresAt = minted.expiresAt;
    }

    const nextVersion = existing.version + 1;
    const nextAuditChecksum = computeAuditChecksum(
      {
        teamId: parsed.teamId,
        idempotencyKey: existing.idempotencyKey,
        dashboardSlug: nextDashboardSlug,
        cronExpression: nextCronExpression,
        jwtTtlSeconds: nextJwtTtlSeconds,
        embedTokenHash: nextEmbedTokenHash,
        status: nextStatus,
        version: nextVersion,
        payloadJson: nextPayloadJson,
      },
      this.signingSecret,
    );

    const updated = await this.runWithCircuitBreaker(parsed.teamId, () =>
      this.repository.updateWithOptimisticLock({
        teamId: parsed.teamId,
        id: existing.id,
        expectedVersion: parsed.version,
        data: {
          dashboardSlug: nextDashboardSlug,
          cronExpression: nextCronExpression,
          jwtTtlSeconds: nextJwtTtlSeconds,
          embedTokenHash: nextEmbedTokenHash,
          renderP95Ms: nextRenderP95Ms,
          status: nextStatus,
          auditChecksum: nextAuditChecksum,
          payloadJson: nextPayloadJson,
        },
      }),
    );

    if (!updated) {
      throw new EmbeddedBiServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        "Report schedule was concurrently modified. Retry with the latest version.",
      );
    }

    const dto = serializeReportSchedule(updated);
    const event = createCloudEvent({
      type: EMBEDDED_BI_EVENT_TYPE,
      source: EMBEDDED_BI_EVENT_SOURCE,
      subject: `team/${parsed.teamId}/schedule/${updated.id}`,
      data: {
        featureId: EMBEDDED_BI_FEATURE_ID,
        action: "updated",
        teamId: parsed.teamId,
        scheduleId: updated.id,
        status: updated.status,
        version: updated.version,
        tokenRotated: mintedToken !== undefined,
        actorUserId,
      },
    });

    return {
      featureId: EMBEDDED_BI_FEATURE_ID,
      data: dto,
      ...(mintedToken
        ? { embedToken: mintedToken, embedTokenExpiresAt: mintedExpiresAt }
        : {}),
      degraded: dto.status === "DEGRADED",
      event,
    };
  }

  async deleteSchedule(
    input: DeleteReportScheduleInput,
    actorUserId: string,
  ): Promise<
    ReportScheduleActionResult<{
      id: string;
      teamId: string;
      deleted: true;
    }>
  > {
    const parsed = deleteReportScheduleSchema.parse(input);
    this.enforceResilience(parsed.teamId);

    const existing = await this.runWithCircuitBreaker(parsed.teamId, () =>
      this.repository.findById(parsed.teamId, parsed.id),
    );

    if (!existing) {
      throw new EmbeddedBiServiceError(
        404,
        "SCHEDULE_NOT_FOUND",
        "Report schedule not found for this team.",
      );
    }

    if (parsed.version !== undefined && existing.version !== parsed.version) {
      throw new EmbeddedBiServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected version ${parsed.version}, but current version is ${existing.version}.`,
      );
    }

    const deleted = await this.runWithCircuitBreaker(parsed.teamId, () =>
      this.repository.deleteById({
        teamId: parsed.teamId,
        id: parsed.id,
        expectedVersion: parsed.version,
      }),
    );

    if (!deleted) {
      throw new EmbeddedBiServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        "Report schedule could not be deleted due to a concurrent update.",
      );
    }

    const event = createCloudEvent({
      type: EMBEDDED_BI_EVENT_TYPE,
      source: EMBEDDED_BI_EVENT_SOURCE,
      subject: `team/${parsed.teamId}/schedule/${parsed.id}`,
      data: {
        featureId: EMBEDDED_BI_FEATURE_ID,
        action: "deleted",
        teamId: parsed.teamId,
        scheduleId: parsed.id,
        actorUserId,
      },
    });

    return {
      featureId: EMBEDDED_BI_FEATURE_ID,
      data: {
        id: parsed.id,
        teamId: parsed.teamId,
        deleted: true,
      },
      event,
    };
  }

  async verifyScheduleEmbedToken(params: {
    teamId: string;
    scheduleId: string;
    token: string;
  }): Promise<VerifyEmbedTokenResult> {
    this.enforceResilience(params.teamId);

    const schedule = await this.runWithCircuitBreaker(params.teamId, () =>
      this.repository.findById(params.teamId, params.scheduleId),
    );

    if (!schedule) {
      return { valid: false, reason: "SCHEDULE_NOT_FOUND" };
    }

    if (schedule.status === "REVOKED" || schedule.status === "PAUSED") {
      return { valid: false, reason: "SCHEDULE_INACTIVE" };
    }

    const jwtResult = verifyEmbedJwt({
      token: params.token,
      expectedTeamId: params.teamId,
      expectedDashboardSlug: schedule.dashboardSlug,
      nowMs: this.now(),
      secret: this.signingSecret,
    });

    if (!jwtResult.valid) {
      return jwtResult;
    }

    if (hashEmbedToken(params.token) !== schedule.embedTokenHash) {
      return { valid: false, reason: "TOKEN_HASH_MISMATCH" };
    }

    return jwtResult;
  }

  resetResilience(teamId?: string): void {
    this.circuitBreaker.reset(teamId);
    this.rateLimiter.reset(teamId);
  }
}

let defaultServiceInstance: EmbeddedBiService | null = null;

export function getDefaultEmbeddedBiService(): EmbeddedBiService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = new EmbeddedBiService();
  }
  return defaultServiceInstance;
}
