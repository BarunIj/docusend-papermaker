import { randomUUID } from "node:crypto";
import {
  sha256Hex,
  signExecutionPlan,
  validateStepsDag,
  verifyExecutionPlanSignature,
} from "./crypto";
import {
  PrismaNlAiExecutionRepository,
  type NlAiExecutionRepository,
} from "./repository";
import {
  NL_AI_EXECUTION_FEATURE_ID,
  NlAiExecutionError,
  type CreateNlPlanInput,
  type NlAiExecutionPlanRecord,
  type NlPlanStatus,
  type PatchNlPlanInput,
} from "./types";

interface BucketState {
  tokens: number;
  lastRefillMs: number;
}

export interface NlAiExecutionServiceOptions {
  repository?: NlAiExecutionRepository;
  explicitSecret?: string;
  rateLimitCapacity?: number;
  rateLimitRefillPerSec?: number;
  circuitFailureThreshold?: number;
  circuitWindowMs?: number;
  now?: () => number;
}

export class NlAiExecutionService {
  private readonly repository: NlAiExecutionRepository;
  private readonly explicitSecret?: string;
  private readonly rateLimitCapacity: number;
  private readonly rateLimitRefillPerSec: number;
  private readonly circuitFailureThreshold: number;
  private readonly circuitWindowMs: number;
  private readonly now: () => number;

  private readonly buckets = new Map<string, BucketState>();
  private readonly failures = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();

  constructor(options: NlAiExecutionServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaNlAiExecutionRepository();
    this.explicitSecret = options.explicitSecret;
    this.rateLimitCapacity = options.rateLimitCapacity ?? 30;
    this.rateLimitRefillPerSec = options.rateLimitRefillPerSec ?? 1;
    this.circuitFailureThreshold = options.circuitFailureThreshold ?? 5;
    this.circuitWindowMs = options.circuitWindowMs ?? 30_000;
    this.now = options.now ?? (() => Date.now());
  }

  isDegraded(teamId: string): boolean {
    const cutoff = this.now() - this.circuitWindowMs;
    const recent = (this.failures.get(teamId) ?? []).filter((t) => t >= cutoff);
    this.failures.set(teamId, recent);
    if (recent.length >= this.circuitFailureThreshold) {
      this.degradedTenants.add(teamId);
      return true;
    }
    this.degradedTenants.delete(teamId);
    return false;
  }

  recordFailure(teamId: string): void {
    const nowMs = this.now();
    const cutoff = nowMs - this.circuitWindowMs;
    const recent = (this.failures.get(teamId) ?? []).filter((t) => t >= cutoff);
    recent.push(nowMs);
    this.failures.set(teamId, recent);
    if (recent.length >= this.circuitFailureThreshold) {
      this.degradedTenants.add(teamId);
    }
  }

  private assertGuards(teamId: string): void {
    if (this.isDegraded(teamId)) {
      throw new NlAiExecutionError(
        "CIRCUIT_BREAKER_OPEN",
        "Autonomous NL AI execution service is temporarily degraded for this tenant.",
        503,
        { teamId, degraded: true },
      );
    }
    const nowMs = this.now();
    const bucket = this.buckets.get(teamId) ?? {
      tokens: this.rateLimitCapacity,
      lastRefillMs: nowMs,
    };
    const elapsedSec = Math.max(0, (nowMs - bucket.lastRefillMs) / 1000);
    const refilled = Math.min(
      this.rateLimitCapacity,
      bucket.tokens + elapsedSec * this.rateLimitRefillPerSec,
    );
    if (refilled < 1) {
      this.buckets.set(teamId, { tokens: refilled, lastRefillMs: nowMs });
      throw new NlAiExecutionError(
        "RATE_LIMITED",
        "Per-tenant NL AI execution rate limit exceeded.",
        429,
        { teamId },
      );
    }
    this.buckets.set(teamId, { tokens: refilled - 1, lastRefillMs: nowMs });
  }

  async listPlans(params: {
    teamId: string;
    status?: NlPlanStatus;
    limit: number;
  }): Promise<{
    plans: NlAiExecutionPlanRecord[];
    degraded: boolean;
    featureId: string;
  }> {
    this.assertGuards(params.teamId);
    const plans = await this.repository.list(params);
    return {
      plans,
      degraded: this.degradedTenants.has(params.teamId),
      featureId: NL_AI_EXECUTION_FEATURE_ID,
    };
  }

  async createPlan(params: {
    teamId: string;
    actorId: string;
    input: CreateNlPlanInput;
    idempotencyKey?: string;
  }): Promise<{
    plan: NlAiExecutionPlanRecord;
    executionOrder: string[];
    deduplicated: boolean;
    cloudEvent: Record<string, unknown>;
  }> {
    this.assertGuards(params.teamId);

    let executionOrder: string[];
    try {
      executionOrder = validateStepsDag(params.input.steps);
    } catch (err) {
      throw new NlAiExecutionError(
        "INVALID_EXECUTION_DAG",
        err instanceof Error ? err.message : "Invalid execution DAG.",
        400,
      );
    }

    const effectiveIdem =
      params.idempotencyKey ?? params.input.idempotencyKey ?? null;
    if (effectiveIdem) {
      const existing = await this.repository.findByIdempotencyKey(
        params.teamId,
        effectiveIdem,
      );
      if (existing) {
        return {
          plan: existing,
          executionOrder,
          deduplicated: true,
          cloudEvent: this.buildCloudEvent("nl.ai.plan.replayed", existing),
        };
      }
    }

    const planId = randomUUID();
    const requiresHitlApproval = params.input.steps.some(
      (s) => s.requiresExternalInvite || s.mode === "AGENTIC",
    );
    const initialStatus: NlPlanStatus = requiresHitlApproval
      ? "AWAITING_HITL_APPROVAL"
      : "APPROVED";

    const planSignatureHex = signExecutionPlan({
      teamId: params.teamId,
      planId,
      status: initialStatus,
      stepIds: executionOrder,
      version: 1,
      explicitSecret: this.explicitSecret,
    });

    const created = await this.repository.create({
      id: planId,
      teamId: params.teamId,
      dataroomId: params.input.dataroomId ?? null,
      promptText: params.input.promptText,
      status: initialStatus,
      requiresHitlApproval,
      approvedByUserId: requiresHitlApproval ? null : params.actorId,
      approvedAt: requiresHitlApproval
        ? null
        : new Date(this.now()).toISOString(),
      frozenAt: null,
      guardrailsJson: {
        strict_vdr_acl_scope: true,
        dynamic_watermark_enforced: true,
        no_unapproved_external_invite: true,
      },
      stepsDagJson: params.input.steps,
      planSignatureHex,
      idempotencyKey: effectiveIdem,
      version: 1,
      deletedAt: null,
    });

    const usageIdem = `nl.plan.create:${planId}:${effectiveIdem ?? "auto"}`;
    await this.repository.appendUsageEvent({
      teamId: params.teamId,
      planId: created.id,
      actorId: params.actorId,
      eventType: "NL_PLAN_CREATED",
      units: params.input.steps.length,
      idempotencyKey: usageIdem,
      eventHash: sha256Hex(
        `${params.teamId}|${created.id}|${usageIdem}|${planSignatureHex}`,
      ),
      metadataJson: {
        stepCount: params.input.steps.length,
        requiresHitlApproval,
      },
    });

    return {
      plan: created,
      executionOrder,
      deduplicated: false,
      cloudEvent: this.buildCloudEvent("nl.ai.plan.created", created),
    };
  }

  async mutatePlan(params: {
    teamId: string;
    actorId: string;
    input: PatchNlPlanInput;
  }): Promise<{
    plan: NlAiExecutionPlanRecord;
    cloudEvent: Record<string, unknown>;
  }> {
    this.assertGuards(params.teamId);
    const existing = await this.repository.findById(
      params.teamId,
      params.input.id,
    );
    if (!existing) {
      throw new NlAiExecutionError(
        "NOT_FOUND",
        "NL AI execution plan not found.",
        404,
      );
    }

    const stepIds = validateStepsDag(existing.stepsDagJson);
    const sigOk = verifyExecutionPlanSignature({
      teamId: existing.teamId,
      planId: existing.id,
      status: existing.status,
      stepIds,
      version: existing.version,
      signatureHex: existing.planSignatureHex,
      explicitSecret: this.explicitSecret,
    });
    if (!sigOk) {
      throw new NlAiExecutionError(
        "PLAN_SIGNATURE_INVALID",
        "Execution plan HMAC signature verification failed.",
        403,
      );
    }

    if (params.input.action === "FREEZE_REVOKE") {
      const nextVersion = existing.version + 1;
      const nextSig = signExecutionPlan({
        teamId: existing.teamId,
        planId: existing.id,
        status: "FROZEN",
        stepIds,
        version: nextVersion,
        explicitSecret: this.explicitSecret,
      });
      const updated = await this.repository.updateWithOptimisticLock({
        teamId: params.teamId,
        id: existing.id,
        expectedVersion: params.input.expectedVersion,
        patch: {
          status: "FROZEN",
          frozenAt: new Date(this.now()).toISOString(),
          planSignatureHex: nextSig,
        },
      });
      if (!updated) {
        throw new NlAiExecutionError(
          "VERSION_CONFLICT",
          "Optimistic lock version mismatch.",
          409,
        );
      }
      return {
        plan: updated,
        cloudEvent: this.buildCloudEvent("nl.ai.plan.frozen", updated),
      };
    }

    if (existing.status === "FROZEN") {
      throw new NlAiExecutionError(
        "PLAN_FROZEN",
        "Frozen execution plan cannot be approved or executed.",
        409,
      );
    }

    if (params.input.action === "APPROVE_HITL") {
      const nextVersion = existing.version + 1;
      const nextSig = signExecutionPlan({
        teamId: existing.teamId,
        planId: existing.id,
        status: "APPROVED",
        stepIds,
        version: nextVersion,
        explicitSecret: this.explicitSecret,
      });
      const updated = await this.repository.updateWithOptimisticLock({
        teamId: params.teamId,
        id: existing.id,
        expectedVersion: params.input.expectedVersion,
        patch: {
          status: "APPROVED",
          approvedByUserId: params.actorId,
          approvedAt: new Date(this.now()).toISOString(),
          planSignatureHex: nextSig,
        },
      });
      if (!updated) {
        throw new NlAiExecutionError(
          "VERSION_CONFLICT",
          "Optimistic lock version mismatch.",
          409,
        );
      }
      return {
        plan: updated,
        cloudEvent: this.buildCloudEvent("nl.ai.plan.approved", updated),
      };
    }

    // EXECUTE_PLAN — enforce HITL approval gate!
    if (existing.requiresHitlApproval && existing.status !== "APPROVED") {
      throw new NlAiExecutionError(
        "HITL_APPROVAL_REQUIRED",
        "Deal-owner HITL approval is required before executing external invites or agentic steps.",
        403,
      );
    }

    const nextVersion = existing.version + 1;
    const nextSig = signExecutionPlan({
      teamId: existing.teamId,
      planId: existing.id,
      status: "EXECUTED",
      stepIds,
      version: nextVersion,
      explicitSecret: this.explicitSecret,
    });
    const updated = await this.repository.updateWithOptimisticLock({
      teamId: params.teamId,
      id: existing.id,
      expectedVersion: params.input.expectedVersion,
      patch: {
        status: "EXECUTED",
        planSignatureHex: nextSig,
      },
    });
    if (!updated) {
      throw new NlAiExecutionError(
        "VERSION_CONFLICT",
        "Optimistic lock version mismatch.",
        409,
      );
    }

    const execIdem = `nl.plan.exec:${updated.id}:v${updated.version}`;
    await this.repository.appendUsageEvent({
      teamId: params.teamId,
      planId: updated.id,
      actorId: params.actorId,
      eventType: "NL_PLAN_EXECUTED",
      units: updated.stepsDagJson.length,
      idempotencyKey: execIdem,
      eventHash: sha256Hex(
        `${params.teamId}|${updated.id}|${execIdem}|${nextSig}`,
      ),
      metadataJson: { executedStepIds: stepIds },
    });

    return {
      plan: updated,
      cloudEvent: this.buildCloudEvent("nl.ai.plan.executed", updated),
    };
  }

  async deletePlan(params: {
    teamId: string;
    id: string;
  }): Promise<{ deleted: boolean; id: string }> {
    this.assertGuards(params.teamId);
    const deleted = await this.repository.deleteCascade(
      params.teamId,
      params.id,
    );
    if (!deleted) {
      throw new NlAiExecutionError(
        "NOT_FOUND",
        "NL AI execution plan not found.",
        404,
      );
    }
    return { deleted: true, id: params.id };
  }

  private buildCloudEvent(
    type: string,
    plan: NlAiExecutionPlanRecord,
  ): Record<string, unknown> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      source: `/docusend/teams/${plan.teamId}/nl-ai-execution`,
      type,
      time: new Date(this.now()).toISOString(),
      subject: plan.id,
      data: {
        planId: plan.id,
        status: plan.status,
        version: plan.version,
        requiresHitlApproval: plan.requiresHitlApproval,
      },
    };
  }
}
