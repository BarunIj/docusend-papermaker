import { randomUUID } from "node:crypto";
import { signAgentRunChecksum } from "./crypto";
import type { AutonomousAgentRepository } from "./repository";
import type {
  CreateAutonomousAgentInput,
  PatchAutonomousAgentInput,
} from "./schema";
import {
  AutonomousAgentError,
  type AutonomousAgentCloudEvent,
  type AutonomousAgentRunRecord,
  type PlanGraphNode,
} from "./types";

const EVENT_TYPE =
  "com.signet.r35.self_optimizing_autonomous_domain_agent_v2.v1" as const;
const EVENT_SOURCE = "/api/v2/docusend_papermaker/autonomous-agent";
const BREAKER_FAILURE_THRESHOLD = 5;
const BREAKER_WINDOW_MS = 30_000;
const RATE_LIMIT_CAPACITY = 60;
const RATE_LIMIT_REFILL_PER_MS = 60 / 60_000;

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export function validateAcyclicPlanGraph(nodes: PlanGraphNode[]): string[] {
  const byId = new Map<string, PlanGraphNode>();
  for (const n of nodes) {
    if (byId.has(n.id)) {
      throw new AutonomousAgentError(
        "DUPLICATE_PLAN_NODE",
        `Duplicate plan node id: ${n.id}`,
        400,
      );
    }
    byId.set(n.id, n);
  }

  const state = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=visited
  const order: string[] = [];

  function dfs(id: string): void {
    const cur = state.get(id) ?? 0;
    if (cur === 1) {
      throw new AutonomousAgentError(
        "PLAN_GRAPH_CYCLE",
        `Cycle detected in autonomous plan graph at node ${id}`,
        400,
      );
    }
    if (cur === 2) return;
    state.set(id, 1);
    const node = byId.get(id);
    if (node) {
      for (const dep of node.dependsOn) {
        if (!byId.has(dep)) {
          throw new AutonomousAgentError(
            "UNKNOWN_PLAN_DEPENDENCY",
            `Unknown dependency ${dep} referenced by node ${id}`,
            400,
          );
        }
        dfs(dep);
      }
    }
    state.set(id, 2);
    order.push(id);
  }

  for (const n of nodes) {
    dfs(n.id);
  }
  return order;
}

export class AutonomousAgentService {
  private readonly repo: AutonomousAgentRepository;
  private readonly secretOverride?: string;
  private readonly failureWindows = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly rateLimitCapacity: number;

  constructor(
    repo: AutonomousAgentRepository,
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
      throw new AutonomousAgentError(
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
      throw new AutonomousAgentError(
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
    record: AutonomousAgentRunRecord,
    action: string,
  ): AutonomousAgentCloudEvent<Record<string, unknown>> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject: `teams/${record.teamId}/autonomous-agent/${record.id}`,
      data: {
        action,
        id: record.id,
        teamId: record.teamId,
        goalSummary: record.goalSummary,
        maxSteps: record.maxSteps,
        stepsExecuted: record.stepsExecuted,
        meetsSpinUpSla1500Ms: record.spinUpMs < 1500,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    };
  }

  async listRuns(params: {
    teamId: string;
    status?: string;
    limit: number;
  }): Promise<{ items: AutonomousAgentRunRecord[]; degraded: boolean }> {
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

  async createRun(
    input: CreateAutonomousAgentInput,
    actorUserId: string,
  ): Promise<{
    record: AutonomousAgentRunRecord;
    idempotentReplay: boolean;
    event: AutonomousAgentCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    const executionOrder = validateAcyclicPlanGraph(input.planNodes);
    if (input.planNodes.length > input.maxSteps) {
      throw new AutonomousAgentError(
        "STEP_BUDGET_EXCEEDED",
        `Plan has ${input.planNodes.length} nodes exceeding maxSteps ${input.maxSteps}`,
        400,
      );
    }

    try {
      const existing = await this.repo.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        return {
          record: existing,
          idempotentReplay: true,
          event: this.buildCloudEvent(existing, "autonomous_agent.replayed"),
        };
      }

      const planGraphJson: Record<string, unknown> = {
        nodes: input.planNodes,
        executionOrder,
      };
      const payloadJson: Record<string, unknown> = {
        goalSummary: input.goalSummary,
        maxSteps: input.maxSteps,
        spinUpMs: input.spinUpMs,
        meetsSpinUpSla1500Ms: input.spinUpMs < 1500,
        executionOrder,
        metadata: input.metadata ?? {},
      };
      const auditChecksum = signAgentRunChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          planGraphJson,
          payloadJson,
        },
        this.secretOverride,
      );

      const record = await this.repo.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        goalSummary: input.goalSummary,
        maxSteps: input.maxSteps,
        stepsExecuted: 0,
        spinUpMs: input.spinUpMs,
        planGraphJson,
        status: "PLANNED",
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record,
        idempotentReplay: false,
        event: this.buildCloudEvent(record, "autonomous_agent.created"),
      };
    } catch (err) {
      this.recordFailure(input.teamId);
      throw err;
    }
  }

  async updateRun(input: PatchAutonomousAgentInput): Promise<{
    record: AutonomousAgentRunRecord;
    event: AutonomousAgentCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);
    const current = await this.repo.findById(input.teamId, input.id);
    if (!current) {
      throw new AutonomousAgentError("NOT_FOUND", "Agent run not found", 404);
    }
    if (current.version !== input.expectedVersion) {
      throw new AutonomousAgentError(
        "VERSION_CONFLICT",
        `Expected version ${input.expectedVersion}, found ${current.version}`,
        409,
      );
    }

    const stepsExecuted = input.stepsExecuted ?? current.stepsExecuted;
    if (stepsExecuted > current.maxSteps) {
      throw new AutonomousAgentError(
        "STEP_BUDGET_EXCEEDED",
        `stepsExecuted (${stepsExecuted}) exceeds maxSteps (${current.maxSteps})`,
        400,
      );
    }

    const basePayload =
      current.payloadJson && typeof current.payloadJson === "object"
        ? (current.payloadJson as Record<string, unknown>)
        : {};
    const payloadJson: Record<string, unknown> = {
      ...basePayload,
      stepsExecuted,
      ...(input.reason ? { lastUpdateReason: input.reason } : {}),
    };
    const auditChecksum = signAgentRunChecksum(
      {
        teamId: input.teamId,
        id: input.id,
        status: input.status,
        stepsExecuted,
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
      stepsExecuted,
      auditChecksum,
      payloadJson,
    });
    if (!updated) {
      throw new AutonomousAgentError(
        "VERSION_CONFLICT",
        "Concurrent update detected",
        409,
      );
    }

    return {
      record: updated,
      event: this.buildCloudEvent(updated, "autonomous_agent.updated"),
    };
  }

  async deleteRun(teamId: string, id: string): Promise<{ deleted: boolean }> {
    this.enforceRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    const deleted = await this.repo.deleteById(teamId, id);
    if (!deleted) {
      throw new AutonomousAgentError("NOT_FOUND", "Agent run not found", 404);
    }
    return { deleted: true };
  }
}
