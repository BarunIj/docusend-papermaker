import type { AuthenticatedTeamContext } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import { computeOnboardingAuditChecksum } from "./crypto";
import type { OnboardingTemplatesRepository } from "./repository";
import {
  createOnboardingProgressSchema,
  deleteOnboardingProgressSchema,
  listOnboardingProgressQuerySchema,
  patchOnboardingProgressSchema,
  type ValidatedPatchOnboardingProgress,
} from "./schema";
import {
  EVENT_SOURCE,
  EVENT_TYPE,
  FEATURE_ID,
  OnboardingTemplatesError,
  type CreateOnboardingProgressInput,
  type DeleteOnboardingProgressInput,
  type ListOnboardingProgressInput,
  type OnboardingEventAction,
  type OnboardingProgressCloudEvent,
  type OnboardingProgressDeleteResult,
  type OnboardingProgressListResult,
  type OnboardingProgressMutationResult,
  type OnboardingProgressRecord,
  type OnboardingProgressStatus,
  type PatchOnboardingProgressInput,
} from "./types";

export const ALLOWED_STATUS_TRANSITIONS: Readonly<
  Record<OnboardingProgressStatus, readonly OnboardingProgressStatus[]>
> = {
  DRAFT: ["DRAFT", "IMPORTING", "COMPLETED", "DEGRADED"],
  IMPORTING: ["IMPORTING", "COMPLETED", "DEGRADED"],
  DEGRADED: ["DRAFT", "IMPORTING", "DEGRADED"],
  COMPLETED: ["COMPLETED"],
};

export interface StateTransitionResult {
  nextStep: number;
  nextStatus: OnboardingProgressStatus;
  eventAction: OnboardingEventAction;
}

export function validateStateTransition(
  current: OnboardingProgressRecord,
  patch: ValidatedPatchOnboardingProgress,
): StateTransitionResult {
  const action = patch.action ?? "update";

  if (action === "advance") {
    if (current.status === "COMPLETED") {
      throw new OnboardingTemplatesError(
        422,
        "INVALID_STATE_TRANSITION",
        "Completed onboarding progress cannot be advanced.",
      );
    }
    if (current.status === "DEGRADED") {
      throw new OnboardingTemplatesError(
        422,
        "DEGRADED_RECOVERY_REQUIRED",
        "Degraded onboarding progress must be recovered before advancing.",
      );
    }
    const nextStep = Math.min(current.currentStep + 1, current.totalSteps);
    const nextStatus: OnboardingProgressStatus =
      nextStep >= current.totalSteps ? "COMPLETED" : "IMPORTING";
    return {
      nextStep,
      nextStatus,
      eventAction: "advanced",
    };
  }

  if (action === "mark_degraded") {
    if (current.status === "COMPLETED") {
      throw new OnboardingTemplatesError(
        422,
        "INVALID_STATE_TRANSITION",
        "Completed onboarding progress cannot be marked DEGRADED.",
      );
    }
    const nextStep = patch.currentStep ?? current.currentStep;
    if (nextStep < 1 || nextStep > current.totalSteps) {
      throw new OnboardingTemplatesError(
        422,
        "INVALID_STEP_RANGE",
        `currentStep must be between 1 and ${current.totalSteps}.`,
      );
    }
    if (nextStep > current.currentStep + 1) {
      throw new OnboardingTemplatesError(
        422,
        "INVALID_STEP_TRANSITION",
        "Progressive disclosure requires advancing at most one step at a time.",
      );
    }
    return {
      nextStep,
      nextStatus: "DEGRADED",
      eventAction: "degraded",
    };
  }

  if (action === "recover") {
    if (current.status !== "DEGRADED") {
      throw new OnboardingTemplatesError(
        422,
        "INVALID_STATE_TRANSITION",
        "Only DEGRADED onboarding progress can be recovered.",
      );
    }
    const nextStep = patch.currentStep ?? current.currentStep;
    if (nextStep < 1 || nextStep > current.totalSteps) {
      throw new OnboardingTemplatesError(
        422,
        "INVALID_STEP_RANGE",
        `currentStep must be between 1 and ${current.totalSteps}.`,
      );
    }
    if (nextStep > current.currentStep + 1) {
      throw new OnboardingTemplatesError(
        422,
        "INVALID_STEP_TRANSITION",
        "Progressive disclosure requires advancing at most one step at a time.",
      );
    }
    const nextStatus: OnboardingProgressStatus =
      nextStep > 1 ? "IMPORTING" : "DRAFT";
    return {
      nextStep,
      nextStatus,
      eventAction: "recovered",
    };
  }

  const nextStep = patch.currentStep ?? current.currentStep;
  const nextStatus = patch.status ?? current.status;

  if (nextStep < 1 || nextStep > current.totalSteps) {
    throw new OnboardingTemplatesError(
      422,
      "INVALID_STEP_RANGE",
      `currentStep must be between 1 and ${current.totalSteps}.`,
    );
  }

  if (nextStep > current.currentStep + 1) {
    throw new OnboardingTemplatesError(
      422,
      "INVALID_STEP_TRANSITION",
      "Progressive disclosure requires advancing at most one step at a time.",
    );
  }

  if (!ALLOWED_STATUS_TRANSITIONS[current.status].includes(nextStatus)) {
    throw new OnboardingTemplatesError(
      422,
      "INVALID_STATE_TRANSITION",
      `Transition from ${current.status} to ${nextStatus} is not allowed.`,
    );
  }

  if (current.status === "COMPLETED" && nextStep !== current.currentStep) {
    throw new OnboardingTemplatesError(
      422,
      "INVALID_STATE_TRANSITION",
      "Completed onboarding progress cannot change steps.",
    );
  }

  if (nextStatus === "COMPLETED" && nextStep < current.totalSteps) {
    throw new OnboardingTemplatesError(
      422,
      "INCOMPLETE_STEPS",
      `Cannot mark onboarding progress COMPLETED at step ${nextStep} of ${current.totalSteps}.`,
    );
  }

  let eventAction: OnboardingEventAction = "updated";
  if (nextStatus === "DEGRADED") {
    eventAction = "degraded";
  } else if (nextStep > current.currentStep) {
    eventAction = "advanced";
  }

  return {
    nextStep,
    nextStatus,
    eventAction,
  };
}

export function buildOnboardingCloudEvent(
  action: OnboardingEventAction,
  record: OnboardingProgressRecord,
  actorUserId: string,
): OnboardingProgressCloudEvent {
  return createCloudEvent({
    type: EVENT_TYPE,
    source: EVENT_SOURCE,
    subject: `team/${record.teamId}/onboarding-progress/${record.id}`,
    data: {
      featureId: FEATURE_ID,
      action,
      recordId: record.id,
      teamId: record.teamId,
      templateSlug: record.templateSlug,
      sourceSystem: record.sourceSystem,
      currentStep: record.currentStep,
      totalSteps: record.totalSteps,
      importedItems: record.importedItems,
      status: record.status,
      version: record.version,
      auditChecksum: record.auditChecksum,
      actorUserId,
    },
  });
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as { code?: unknown; message?: unknown };
  if (candidate.code === "P2002") return true;
  if (
    typeof candidate.message === "string" &&
    (candidate.message.includes("uq_f19_team_idempotency") ||
      candidate.message.toLowerCase().includes("unique constraint"))
  ) {
    return true;
  }
  return false;
}

export interface OnboardingTemplatesServiceOptions {
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
}

export class OnboardingTemplatesService {
  private readonly repository: OnboardingTemplatesRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => number;

  constructor(
    repository: OnboardingTemplatesRepository,
    options?: OnboardingTemplatesServiceOptions,
  ) {
    this.repository = repository;
    this.circuitBreaker =
      options?.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options?.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options?.signingSecret;
    this.now = options?.now ?? (() => Date.now());
  }

  private assertTenantIsolation(
    actor: AuthenticatedTeamContext,
    requestedTeamId: string,
  ): void {
    if (requestedTeamId !== actor.teamId) {
      throw new OnboardingTemplatesError(
        403,
        "TENANT_MISMATCH",
        "Forbidden: cross-tenant onboarding progress access is not allowed.",
      );
    }
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new OnboardingTemplatesError(
        429,
        "RATE_LIMITED",
        "Rate limit exceeded for onboarding templates API. Please retry shortly.",
        {
          retryAfterSec: decision.retryAfterSec,
          details: { remaining: decision.remaining },
        },
      );
    }
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const nowMs = this.now();
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new OnboardingTemplatesError(
        503,
        "CIRCUIT_OPEN",
        "Onboarding templates service is temporarily in degraded mode due to upstream storage failures.",
      );
    }

    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (err) {
      if (
        err instanceof OnboardingTemplatesError ||
        err instanceof EnvConfigError
      ) {
        throw err;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw new OnboardingTemplatesError(
        503,
        "STORAGE_UNAVAILABLE",
        "Unable to reach onboarding progress storage. Please try again.",
      );
    }
  }

  async list(
    actor: AuthenticatedTeamContext,
    rawInput: ListOnboardingProgressInput,
  ): Promise<OnboardingProgressListResult> {
    const parsed = listOnboardingProgressQuerySchema.parse(rawInput);
    this.assertTenantIsolation(actor, parsed.teamId);
    this.enforceRateLimit(actor.teamId);

    if (this.circuitBreaker.isOpen(actor.teamId, this.now())) {
      return {
        items: [],
        total: 0,
        limit: parsed.limit,
        offset: parsed.offset,
        degraded: true,
        warning:
          "Onboarding importer is temporarily in degraded mode; showing fallback state while storage recovers.",
      };
    }

    const { items, total } = await this.runWithCircuitBreaker(
      actor.teamId,
      () =>
        this.repository.list({
          teamId: actor.teamId,
          templateSlug: parsed.templateSlug,
          status: parsed.status,
          sourceSystem: parsed.sourceSystem,
          limit: parsed.limit,
          offset: parsed.offset,
        }),
    );

    const hasDegradedRecord = items.some((item) => item.status === "DEGRADED");

    return {
      items,
      total,
      limit: parsed.limit,
      offset: parsed.offset,
      degraded: hasDegradedRecord,
      ...(hasDegradedRecord
        ? {
            warning:
              "One or more onboarding imports are in DEGRADED state and require recovery.",
          }
        : {}),
    };
  }

  async create(
    actor: AuthenticatedTeamContext,
    rawInput: CreateOnboardingProgressInput,
  ): Promise<OnboardingProgressMutationResult> {
    const parsed = createOnboardingProgressSchema.parse(rawInput);
    this.assertTenantIsolation(actor, parsed.teamId);
    this.enforceRateLimit(actor.teamId);

    const existing = await this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.findByIdempotencyKey(actor.teamId, parsed.idempotencyKey),
    );

    if (existing) {
      if (existing.teamId !== actor.teamId) {
        throw new OnboardingTemplatesError(
          403,
          "TENANT_MISMATCH",
          "Forbidden: cross-tenant onboarding progress access is not allowed.",
        );
      }
      return {
        record: existing,
        idempotentReplay: true,
        event: buildOnboardingCloudEvent("created", existing, actor.userId),
      };
    }

    const auditChecksum = computeOnboardingAuditChecksum(
      {
        teamId: actor.teamId,
        idempotencyKey: parsed.idempotencyKey,
        templateSlug: parsed.templateSlug,
        sourceSystem: parsed.sourceSystem,
        currentStep: parsed.currentStep,
        totalSteps: parsed.totalSteps,
        importedItems: parsed.importedItems,
        status: parsed.status,
        version: 1,
        payloadJson: parsed.payloadJson,
        createdByUserId: actor.userId,
      },
      this.signingSecret,
    );

    try {
      const created = await this.runWithCircuitBreaker(actor.teamId, () =>
        this.repository.create({
          teamId: actor.teamId,
          idempotencyKey: parsed.idempotencyKey,
          templateSlug: parsed.templateSlug,
          sourceSystem: parsed.sourceSystem,
          currentStep: parsed.currentStep,
          totalSteps: parsed.totalSteps,
          importedItems: parsed.importedItems,
          status: parsed.status,
          version: 1,
          auditChecksum,
          payloadJson: parsed.payloadJson,
          createdByUserId: actor.userId,
        }),
      );

      return {
        record: created,
        idempotentReplay: false,
        event: buildOnboardingCloudEvent("created", created, actor.userId),
      };
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        const replayed = await this.repository.findByIdempotencyKey(
          actor.teamId,
          parsed.idempotencyKey,
        );
        if (replayed) {
          return {
            record: replayed,
            idempotentReplay: true,
            event: buildOnboardingCloudEvent("created", replayed, actor.userId),
          };
        }
      }
      throw err;
    }
  }

  async patch(
    actor: AuthenticatedTeamContext,
    rawInput: PatchOnboardingProgressInput,
  ): Promise<OnboardingProgressMutationResult> {
    const parsed = patchOnboardingProgressSchema.parse(rawInput);
    this.assertTenantIsolation(actor, parsed.teamId);
    this.enforceRateLimit(actor.teamId);

    const existing = await this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.findById(actor.teamId, parsed.id),
    );

    if (!existing) {
      throw new OnboardingTemplatesError(
        404,
        "NOT_FOUND",
        "Onboarding progress record not found for this team.",
      );
    }

    if (existing.teamId !== actor.teamId) {
      throw new OnboardingTemplatesError(
        403,
        "TENANT_MISMATCH",
        "Forbidden: cross-tenant onboarding progress access is not allowed.",
      );
    }

    if (existing.version !== parsed.expectedVersion) {
      throw new OnboardingTemplatesError(
        409,
        "VERSION_CONFLICT",
        `Version conflict: expected version ${parsed.expectedVersion}, current version is ${existing.version}.`,
        {
          details: {
            expectedVersion: parsed.expectedVersion,
            currentVersion: existing.version,
          },
        },
      );
    }

    const { nextStep, nextStatus, eventAction } = validateStateTransition(
      existing,
      parsed,
    );

    const nextSourceSystem = parsed.sourceSystem ?? existing.sourceSystem;
    const nextImportedItems = parsed.importedItems ?? existing.importedItems;
    const nextPayloadJson = parsed.payloadJson
      ? { ...existing.payloadJson, ...parsed.payloadJson }
      : existing.payloadJson;
    const nextVersion = existing.version + 1;

    const auditChecksum = computeOnboardingAuditChecksum(
      {
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        templateSlug: existing.templateSlug,
        sourceSystem: nextSourceSystem,
        currentStep: nextStep,
        totalSteps: existing.totalSteps,
        importedItems: nextImportedItems,
        status: nextStatus,
        version: nextVersion,
        payloadJson: nextPayloadJson,
        createdByUserId: existing.createdByUserId,
      },
      this.signingSecret,
    );

    const updated = await this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.updateOptimistic({
        id: existing.id,
        teamId: actor.teamId,
        expectedVersion: parsed.expectedVersion,
        nextVersion,
        sourceSystem: nextSourceSystem,
        currentStep: nextStep,
        importedItems: nextImportedItems,
        status: nextStatus,
        auditChecksum,
        payloadJson: nextPayloadJson,
      }),
    );

    if (!updated) {
      throw new OnboardingTemplatesError(
        409,
        "VERSION_CONFLICT",
        "Concurrent modification detected; please refresh and retry.",
      );
    }

    return {
      record: updated,
      idempotentReplay: false,
      event: buildOnboardingCloudEvent(eventAction, updated, actor.userId),
      ...(updated.status === "DEGRADED"
        ? {
            degraded: true,
            warning:
              "Onboarding progress is in DEGRADED state and requires recovery.",
          }
        : {}),
    };
  }

  async delete(
    actor: AuthenticatedTeamContext,
    rawInput: DeleteOnboardingProgressInput,
  ): Promise<OnboardingProgressDeleteResult> {
    const parsed = deleteOnboardingProgressSchema.parse(rawInput);
    this.assertTenantIsolation(actor, parsed.teamId);
    this.enforceRateLimit(actor.teamId);

    const existing = await this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.findById(actor.teamId, parsed.id),
    );

    if (!existing) {
      throw new OnboardingTemplatesError(
        404,
        "NOT_FOUND",
        "Onboarding progress record not found for this team.",
      );
    }

    if (
      parsed.expectedVersion !== undefined &&
      existing.version !== parsed.expectedVersion
    ) {
      throw new OnboardingTemplatesError(
        409,
        "VERSION_CONFLICT",
        `Version conflict: expected version ${parsed.expectedVersion}, current version is ${existing.version}.`,
      );
    }

    const deleted = await this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.delete({
        teamId: actor.teamId,
        id: parsed.id,
        expectedVersion: parsed.expectedVersion,
      }),
    );

    if (!deleted) {
      throw new OnboardingTemplatesError(
        409,
        "VERSION_CONFLICT",
        "Record could not be deleted due to concurrent modification.",
      );
    }

    return {
      deleted: true,
      id: existing.id,
      teamId: actor.teamId,
      event: buildOnboardingCloudEvent("deleted", existing, actor.userId),
    };
  }
}
