import { randomUUID } from "node:crypto";

import { computeHardeningChecksum, verifyHardeningChecksum } from "./crypto";
import { type TestHardeningRepository } from "./repository";
import {
  TestHardeningError,
  type CreateHardeningRunInput,
  type DegradedFallbackEnvelope,
  type RecordCheckpointInput,
  type TestDagNode,
  type TestHardeningCheckpointRecord,
  type TestHardeningRunRecord,
  type UpdateHardeningRunInput,
} from "./types";

const MAX_DAG_NODES = 250;

/**
 * Kahn's topological sort validator for test execution DAGs.
 * Rejects empty graphs, duplicate node IDs, unknown dependencies, and cycles.
 */
export function validateAndSortTestDag(nodes: TestDagNode[]): string[] {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    throw new TestHardeningError(
      400,
      "EMPTY_DAG",
      "At least one test DAG node is required.",
    );
  }
  if (nodes.length > MAX_DAG_NODES) {
    throw new TestHardeningError(
      400,
      "DAG_LIMIT_EXCEEDED",
      `Test DAG cannot exceed ${MAX_DAG_NODES} nodes.`,
    );
  }

  const nodeMap = new Map<string, TestDagNode>();
  for (const node of nodes) {
    const id = node.id?.trim();
    if (!id || !node.suite?.trim()) {
      throw new TestHardeningError(
        400,
        "INVALID_DAG_NODE",
        "Each DAG node requires a non-empty id and suite.",
      );
    }
    if (nodeMap.has(id)) {
      throw new TestHardeningError(
        400,
        "DUPLICATE_DAG_NODE",
        `Duplicate DAG node id: "${id}".`,
      );
    }
    nodeMap.set(id, {
      id,
      suite: node.suite.trim(),
      dependsOn: Array.isArray(node.dependsOn) ? node.dependsOn : [],
    });
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const id of nodeMap.keys()) {
    inDegree.set(id, 0);
    dependents.set(id, []);
  }

  for (const node of nodeMap.values()) {
    for (const depId of node.dependsOn) {
      if (!nodeMap.has(depId)) {
        throw new TestHardeningError(
          400,
          "UNKNOWN_DAG_DEPENDENCY",
          `Node "${node.id}" depends on unknown node "${depId}".`,
        );
      }
      if (depId === node.id) {
        throw new TestHardeningError(
          400,
          "CYCLIC_DAG",
          `Self-cycle detected on node "${node.id}".`,
        );
      }
      inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
      dependents.get(depId)!.push(node.id);
    }
  }

  const queue: string[] = [];
  for (const [id, degree] of inDegree.entries()) {
    if (degree === 0) queue.push(id);
  }
  queue.sort();

  const ordered: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    ordered.push(current);
    const nextNodes = dependents.get(current) ?? [];
    for (const nextId of nextNodes) {
      const nextDegree = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, nextDegree);
      if (nextDegree === 0) {
        queue.push(nextId);
        queue.sort();
      }
    }
  }

  if (ordered.length !== nodeMap.size) {
    throw new TestHardeningError(
      400,
      "CYCLIC_DAG",
      "Cyclic dependency detected in test execution DAG.",
    );
  }

  return ordered;
}

export class TestHardeningService {
  private readonly repo: TestHardeningRepository;
  private readonly hmacSecret?: string;
  private readonly degradedTenants = new Set<string>();

  constructor(repo: TestHardeningRepository, hmacSecret?: string) {
    this.repo = repo;
    this.hmacSecret = hmacSecret;
  }

  setTenantDegradedMode(teamId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(teamId);
    } else {
      this.degradedTenants.delete(teamId);
    }
  }

  isTenantDegraded(teamId: string): boolean {
    return this.degradedTenants.has(teamId);
  }

  private buildRunChecksumPayload(record: {
    teamId: string;
    idempotencyKey: string;
    suiteName: string;
    status: string;
    passedCount: number;
    failedCount: number;
    skippedCount: number;
    version: number;
  }): Record<string, unknown> {
    return {
      teamId: record.teamId,
      idempotencyKey: record.idempotencyKey,
      suiteName: record.suiteName,
      status: record.status,
      passedCount: record.passedCount,
      failedCount: record.failedCount,
      skippedCount: record.skippedCount,
      version: record.version,
    };
  }

  async createRun(input: CreateHardeningRunInput): Promise<{
    run: TestHardeningRunRecord;
    executionOrder: string[];
    idempotentReplay: boolean;
    fallback?: DegradedFallbackEnvelope;
  }> {
    const idempotencyKey = input.idempotencyKey?.trim();
    if (!idempotencyKey) {
      throw new TestHardeningError(
        400,
        "MISSING_IDEMPOTENCY_KEY",
        "Idempotency-Key is required.",
      );
    }
    const suiteName = input.suiteName?.trim();
    if (!suiteName) {
      throw new TestHardeningError(
        400,
        "MISSING_SUITE_NAME",
        "suiteName is required.",
      );
    }

    const executionOrder = validateAndSortTestDag(input.dagNodes);

    const existing = await this.repo.findByIdempotencyKey(
      input.teamId,
      idempotencyKey,
    );
    if (existing) {
      return {
        run: existing,
        executionOrder,
        idempotentReplay: true,
      };
    }

    const degraded = this.isTenantDegraded(input.teamId);
    const status = degraded ? "DEGRADED_FALLBACK" : "QUEUED";
    const auditChecksum = computeHardeningChecksum(
      this.buildRunChecksumPayload({
        teamId: input.teamId,
        idempotencyKey,
        suiteName,
        status,
        passedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        version: 1,
      }),
      this.hmacSecret,
    );

    const run = await this.repo.createRun({
      teamId: input.teamId,
      idempotencyKey,
      suiteName,
      status,
      dagGraphJson: input.dagNodes,
      payloadJson: {
        ...(input.metadata ?? {}),
        executionOrder,
        degradedFallbackUsed: degraded,
      },
      passedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      version: 1,
      auditChecksum,
      createdByUserId: input.createdByUserId,
    });

    if (degraded) {
      return {
        run,
        executionOrder,
        idempotentReplay: false,
        fallback: {
          code: "OWN03_PROVIDER_UNAVAILABLE",
          retryable: true,
          degraded_fallback_used: true,
          correlation_id: randomUUID(),
          executionOrder,
        },
      };
    }

    return { run, executionOrder, idempotentReplay: false };
  }

  async listRuns(teamId: string): Promise<TestHardeningRunRecord[]> {
    return this.repo.listRuns(teamId);
  }

  async getRun(teamId: string, runId: string): Promise<TestHardeningRunRecord> {
    const run = await this.repo.getRun(teamId, runId);
    if (!run) {
      throw new TestHardeningError(
        404,
        "RUN_NOT_FOUND",
        "Test hardening run not found for this team.",
      );
    }
    return run;
  }

  verifyRunIntegrity(run: TestHardeningRunRecord): boolean {
    return verifyHardeningChecksum(
      this.buildRunChecksumPayload(run),
      run.auditChecksum,
      this.hmacSecret,
    );
  }

  async updateRunStatus(
    input: UpdateHardeningRunInput,
  ): Promise<TestHardeningRunRecord> {
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw new TestHardeningError(
        400,
        "INVALID_EXPECTED_VERSION",
        "expectedVersion must be a positive integer.",
      );
    }
    if (
      input.passedCount < 0 ||
      input.failedCount < 0 ||
      input.skippedCount < 0
    ) {
      throw new TestHardeningError(
        400,
        "INVALID_TEST_COUNTS",
        "Test counts must be non-negative integers.",
      );
    }

    const existing = await this.repo.getRun(input.teamId, input.runId);
    if (!existing) {
      throw new TestHardeningError(
        404,
        "RUN_NOT_FOUND",
        "Test hardening run not found for this team.",
      );
    }

    const nextVersion = input.expectedVersion + 1;
    const auditChecksum = computeHardeningChecksum(
      this.buildRunChecksumPayload({
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        suiteName: existing.suiteName,
        status: input.status,
        passedCount: input.passedCount,
        failedCount: input.failedCount,
        skippedCount: input.skippedCount,
        version: nextVersion,
      }),
      this.hmacSecret,
    );

    const updated = await this.repo.updateRunWithVersion({
      teamId: input.teamId,
      runId: input.runId,
      expectedVersion: input.expectedVersion,
      status: input.status,
      passedCount: input.passedCount,
      failedCount: input.failedCount,
      skippedCount: input.skippedCount,
      auditChecksum,
    });

    if (!updated) {
      throw new TestHardeningError(
        409,
        "VERSION_CONFLICT",
        "Run was modified concurrently; refresh and retry with latest version.",
      );
    }

    return updated;
  }

  async recordCheckpoint(
    input: RecordCheckpointInput,
  ): Promise<TestHardeningCheckpointRecord> {
    const startedAt = Date.now();
    const run = await this.getRun(input.teamId, input.runId);
    const nodeExists = run.dagGraphJson.some((n) => n.id === input.nodeId);
    if (!nodeExists) {
      throw new TestHardeningError(
        400,
        "UNKNOWN_DAG_NODE",
        `Node "${input.nodeId}" does not belong to run "${input.runId}".`,
      );
    }
    const serverMeasuredDurationMs = Math.max(0, Date.now() - startedAt);
    const auditChecksum = computeHardeningChecksum(
      {
        teamId: input.teamId,
        runId: input.runId,
        nodeId: input.nodeId,
        status: input.status,
        durationMs: serverMeasuredDurationMs,
      },
      this.hmacSecret,
    );
    return this.repo.createCheckpoint({
      teamId: input.teamId,
      runId: input.runId,
      nodeId: input.nodeId,
      status: input.status,
      durationMs: serverMeasuredDurationMs,
      auditChecksum,
    });
  }

  async listCheckpoints(
    teamId: string,
    runId: string,
  ): Promise<TestHardeningCheckpointRecord[]> {
    await this.getRun(teamId, runId);
    return this.repo.listCheckpoints(teamId, runId);
  }

  async deleteRun(teamId: string, runId: string): Promise<{ deleted: true }> {
    const deleted = await this.repo.deleteRunCascade(teamId, runId);
    if (!deleted) {
      throw new TestHardeningError(
        404,
        "RUN_NOT_FOUND",
        "Test hardening run not found for this team.",
      );
    }
    return { deleted: true };
  }
}
