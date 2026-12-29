import {
  type CloudEventEnvelope,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import { computePolicyAuditChecksum } from "./crypto";
import {
  PrismaWebauthnStepupPolicyRepository,
  type WebauthnStepupPolicyRepository,
} from "./repository";
import {
  EVENT_SOURCE,
  EVENT_TYPE,
  FEATURE_ID,
  MAX_VERIFY_LATENCY_SLA_MS,
  type CreateWebauthnStepupPolicyInput,
  type DeleteWebauthnStepupPolicyInput,
  type ListPoliciesResult,
  type StepupEvaluationInput,
  type StepupEvaluationResult,
  type UpdateWebauthnStepupPolicyInput,
  type WebauthnStepupPolicyRecord,
  type WebauthnStepupPolicyStatus,
} from "./types";

export class WebauthnStepupServiceError extends Error {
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
    this.name = "WebauthnStepupServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

export interface ServiceMutationResult<T> {
  data: T;
  event: CloudEventEnvelope<Record<string, unknown>>;
  idempotentReplay?: boolean;
}

export interface WebauthnStepupPolicyServiceOptions {
  repository?: WebauthnStepupPolicyRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export function evaluateStepupPolicy(
  input: StepupEvaluationInput,
): StepupEvaluationResult {
  const { policy, userEmail, hasFido2Assertion, observedVerifyLatencyMs } =
    input;
  const reasons: string[] = [];

  const emailParts = userEmail.trim().toLowerCase().split("@");
  const emailDomain = emailParts.length === 2 ? emailParts[1] : "";
  const normalizedTargetDomain = policy.ssoDomain.trim().toLowerCase();
  const domainMatched =
    emailDomain.length > 0 && emailDomain === normalizedTargetDomain;

  const effectiveLatencyMs = observedVerifyLatencyMs ?? policy.verifyLatencyMs;
  const slaWithinBudget = effectiveLatencyMs < MAX_VERIFY_LATENCY_SLA_MS;

  if (policy.status === "DISABLED") {
    return {
      allowed: true,
      folderId: policy.folderId,
      domainMatched,
      fido2Satisfied: !policy.requireFido2 || hasFido2Assertion,
      slaWithinBudget,
      effectiveLatencyMs,
      recommendedStatus: "DISABLED",
      reasons: ["Policy is disabled; step-up check bypassed."],
    };
  }

  const fido2Satisfied = !policy.requireFido2 || hasFido2Assertion;
  if (!domainMatched) {
    reasons.push(
      `Email domain "${emailDomain || "(invalid)"}" does not match SSO domain "${normalizedTargetDomain}".`,
    );
  }
  if (!fido2Satisfied) {
    reasons.push("Hardware-key (FIDO2/WebAuthn) assertion is required.");
  }
  if (!slaWithinBudget) {
    reasons.push(
      `Passkey verification latency ${effectiveLatencyMs}ms exceeded ${MAX_VERIFY_LATENCY_SLA_MS}ms SLA.`,
    );
  }

  const recommendedStatus: WebauthnStepupPolicyStatus = slaWithinBudget
    ? policy.status
    : "DEGRADED";

  const allowed =
    policy.status === "OPTIONAL"
      ? true
      : domainMatched && fido2Satisfied && slaWithinBudget;

  return {
    allowed,
    folderId: policy.folderId,
    domainMatched,
    fido2Satisfied,
    slaWithinBudget,
    effectiveLatencyMs,
    recommendedStatus,
    reasons,
  };
}

export class WebauthnStepupPolicyService {
  private readonly repository: WebauthnStepupPolicyRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: WebauthnStepupPolicyServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaWebauthnStepupPolicyRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private assertResilience(teamId: string): void {
    const rate = this.rateLimiter.consume(teamId);
    if (!rate.allowed) {
      throw new WebauthnStepupServiceError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team "${teamId}". Retry in ${rate.retryAfterSec}s.`,
        rate.retryAfterSec,
      );
    }
    if (this.circuitBreaker.isOpen(teamId)) {
      throw new WebauthnStepupServiceError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        `Service temporarily degraded for team "${teamId}" due to repeated failures.`,
      );
    }
  }

  private async runWithBreaker<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (!(error instanceof WebauthnStepupServiceError)) {
        this.circuitBreaker.recordFailure(teamId);
      }
      throw error;
    }
  }

  private buildEvent(
    action: "created" | "updated" | "deleted" | "replayed",
    record: {
      id: string;
      teamId: string;
      folderId: string;
      ssoDomain: string;
      requireFido2: boolean;
      verifyLatencyMs: number;
      status: string;
      version: number;
      auditChecksum: string;
    },
    actorUserId: string,
  ): CloudEventEnvelope<Record<string, unknown>> {
    return createCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${record.teamId}/${record.folderId}/${record.id}`,
      data: {
        featureId: FEATURE_ID,
        action,
        id: record.id,
        teamId: record.teamId,
        folderId: record.folderId,
        ssoDomain: record.ssoDomain,
        requireFido2: record.requireFido2,
        verifyLatencyMs: record.verifyLatencyMs,
        slaCompliant: record.verifyLatencyMs < MAX_VERIFY_LATENCY_SLA_MS,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
        actorUserId,
      },
    });
  }

  async listPolicies(
    teamId: string,
    filters?: { folderId?: string; status?: WebauthnStepupPolicyStatus },
  ): Promise<ListPoliciesResult> {
    this.assertResilience(teamId);
    const items = await this.runWithBreaker(teamId, () =>
      this.repository.listByTeam({
        teamId,
        folderId: filters?.folderId,
        status: filters?.status,
      }),
    );
    return { items, total: items.length };
  }

  async createPolicy(
    input: CreateWebauthnStepupPolicyInput,
    actorUserId: string,
  ): Promise<ServiceMutationResult<WebauthnStepupPolicyRecord>> {
    this.assertResilience(input.teamId);

    const existing = await this.runWithBreaker(input.teamId, () =>
      this.repository.findByIdempotencyKey(input.teamId, input.idempotencyKey),
    );
    if (existing) {
      return {
        data: existing,
        event: this.buildEvent("replayed", existing, actorUserId),
        idempotentReplay: true,
      };
    }

    const verifyLatencyMs = input.verifyLatencyMs ?? 450;
    const requestedStatus: WebauthnStepupPolicyStatus =
      input.status ?? "ENFORCED";
    const status: WebauthnStepupPolicyStatus =
      requestedStatus !== "DISABLED" &&
      verifyLatencyMs >= MAX_VERIFY_LATENCY_SLA_MS
        ? "DEGRADED"
        : requestedStatus;
    const requireFido2 = input.requireFido2 ?? true;
    const ssoDomain = input.ssoDomain.trim().toLowerCase();
    const version = 1;

    const auditChecksum = computePolicyAuditChecksum(
      {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        folderId: input.folderId,
        requireFido2,
        ssoDomain,
        verifyLatencyMs,
        status,
        version,
        createdByUserId: actorUserId,
      },
      this.signingSecret,
    );

    const created = await this.runWithBreaker(input.teamId, () =>
      this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        folderId: input.folderId,
        requireFido2,
        ssoDomain,
        verifyLatencyMs,
        status,
        version,
        auditChecksum,
        payloadJson: input.payloadJson ?? {},
        createdByUserId: actorUserId,
      }),
    );

    return {
      data: created,
      event: this.buildEvent("created", created, actorUserId),
      idempotentReplay: false,
    };
  }

  async updatePolicy(
    input: UpdateWebauthnStepupPolicyInput,
    actorUserId: string,
  ): Promise<ServiceMutationResult<WebauthnStepupPolicyRecord>> {
    this.assertResilience(input.teamId);

    const current = await this.runWithBreaker(input.teamId, () =>
      this.repository.findById(input.id, input.teamId),
    );
    if (!current) {
      throw new WebauthnStepupServiceError(
        404,
        "POLICY_NOT_FOUND",
        `Policy "${input.id}" not found for team "${input.teamId}".`,
      );
    }
    if (current.teamId !== input.teamId) {
      throw new WebauthnStepupServiceError(
        403,
        "TENANT_MISMATCH",
        "Forbidden: cross-tenant policy access denied.",
      );
    }
    if (current.version !== input.expectedVersion) {
      throw new WebauthnStepupServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected ${input.expectedVersion}, current is ${current.version}.`,
      );
    }

    const nextFolderId = input.folderId ?? current.folderId;
    const nextRequireFido2 = input.requireFido2 ?? current.requireFido2;
    const nextSsoDomain = (input.ssoDomain ?? current.ssoDomain)
      .trim()
      .toLowerCase();
    const nextVerifyLatencyMs =
      input.verifyLatencyMs ?? current.verifyLatencyMs;
    const requestedStatus = input.status ?? current.status;
    const nextStatus: WebauthnStepupPolicyStatus =
      requestedStatus !== "DISABLED" &&
      nextVerifyLatencyMs >= MAX_VERIFY_LATENCY_SLA_MS
        ? "DEGRADED"
        : requestedStatus;
    const nextVersion = current.version + 1;

    const auditChecksum = computePolicyAuditChecksum(
      {
        teamId: current.teamId,
        idempotencyKey: current.idempotencyKey,
        folderId: nextFolderId,
        requireFido2: nextRequireFido2,
        ssoDomain: nextSsoDomain,
        verifyLatencyMs: nextVerifyLatencyMs,
        status: nextStatus,
        version: nextVersion,
        createdByUserId: current.createdByUserId,
      },
      this.signingSecret,
    );

    const updated = await this.runWithBreaker(input.teamId, () =>
      this.repository.updateWithVersion(
        current.id,
        current.teamId,
        input.expectedVersion,
        {
          folderId: nextFolderId,
          requireFido2: nextRequireFido2,
          ssoDomain: nextSsoDomain,
          verifyLatencyMs: nextVerifyLatencyMs,
          status: nextStatus,
          version: nextVersion,
          auditChecksum,
          payloadJson: input.payloadJson,
        },
      ),
    );
    if (!updated) {
      throw new WebauthnStepupServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: policy "${input.id}" was modified concurrently.`,
      );
    }

    return {
      data: updated,
      event: this.buildEvent("updated", updated, actorUserId),
    };
  }

  async deletePolicy(
    input: DeleteWebauthnStepupPolicyInput,
    actorUserId: string,
  ): Promise<ServiceMutationResult<{ deleted: true; id: string }>> {
    this.assertResilience(input.teamId);

    const existing = await this.runWithBreaker(input.teamId, () =>
      this.repository.findById(input.id, input.teamId),
    );
    if (!existing) {
      throw new WebauthnStepupServiceError(
        404,
        "POLICY_NOT_FOUND",
        `Policy "${input.id}" not found for team "${input.teamId}".`,
      );
    }

    const deleted = await this.runWithBreaker(input.teamId, () =>
      this.repository.deleteById(input.id, input.teamId),
    );
    if (!deleted) {
      throw new WebauthnStepupServiceError(
        404,
        "POLICY_NOT_FOUND",
        `Policy "${input.id}" could not be deleted.`,
      );
    }

    return {
      data: { deleted: true, id: existing.id },
      event: this.buildEvent("deleted", existing, actorUserId),
    };
  }
}
