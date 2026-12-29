import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDeleteAutonomousAgent,
  handleGetAutonomousAgent,
  handlePatchAutonomousAgent,
  handlePostAutonomousAgent,
} from "@/app/api/v2/docusend_papermaker/autonomous-agent/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  signAgentRunChecksum,
  verifyAgentRunChecksum,
} from "@/lib/autonomous-agent/crypto";
import {
  PrismaAutonomousAgentRepository,
  type AutonomousAgentPrismaClient,
  type CreateAutonomousAgentRepoInput,
} from "@/lib/autonomous-agent/repository";
import {
  AutonomousAgentService,
  validateAcyclicPlanGraph,
} from "@/lib/autonomous-agent/service";
import type { AutonomousAgentRunRecord } from "@/lib/autonomous-agent/types";

const TEST_SECRET = "test-agent-secret-0123456789abcdef0123456789abcdef";

function makeFakePrisma() {
  const rows: AutonomousAgentRunRecord[] = [];
  let seq = 1;
  const calls: string[] = [];

  const client: AutonomousAgentPrismaClient = {
    autonomousAgentRun: {
      async findUnique({ where }) {
        calls.push("findUnique");
        const { teamId, idempotencyKey } = where.teamId_idempotencyKey;
        return (
          rows.find(
            (r) => r.teamId === teamId && r.idempotencyKey === idempotencyKey,
          ) ?? null
        );
      },
      async findFirst({ where }) {
        calls.push("findFirst");
        return (
          rows.find((r) => r.teamId === where.teamId && r.id === where.id) ??
          null
        );
      },
      async findMany({ where, take }) {
        calls.push("findMany");
        return rows
          .filter(
            (r) =>
              r.teamId === where.teamId &&
              (!where.status || r.status === where.status),
          )
          .slice(0, take);
      },
      async create({
        data,
      }: {
        data: CreateAutonomousAgentRepoInput & { version: number };
      }) {
        calls.push("create");
        const now = new Date();
        const rec: AutonomousAgentRunRecord = {
          id: `run_${seq++}`,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        rows.push(rec);
        return rec;
      },
      async updateMany({ where, data }) {
        calls.push("updateMany");
        const idx = rows.findIndex(
          (r) =>
            r.id === where.id &&
            r.teamId === where.teamId &&
            r.version === where.version,
        );
        if (idx === -1) return { count: 0 };
        rows[idx] = {
          ...rows[idx],
          status: String(data.status ?? rows[idx].status),
          stepsExecuted: Number(data.stepsExecuted ?? rows[idx].stepsExecuted),
          auditChecksum: String(data.auditChecksum ?? rows[idx].auditChecksum),
          payloadJson: data.payloadJson ?? rows[idx].payloadJson,
          version: rows[idx].version + 1,
          updatedAt: new Date(),
        };
        return { count: 1 };
      },
      async deleteMany({ where }) {
        calls.push("deleteMany");
        const before = rows.length;
        const kept = rows.filter(
          (r) => !(r.id === where.id && r.teamId === where.teamId),
        );
        rows.length = 0;
        rows.push(...kept);
        return { count: before - rows.length };
      },
    },
  };

  return { client, rows, calls };
}

function makeAuthDeps(role: string | null = "ADMIN"): AuthDependencies {
  return {
    getSessionUserId: async () => (role ? "user_1" : null),
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () =>
      role ? { role, status: "ACTIVE", blockedAt: null } : null,
  };
}

describe("R35-F35 Self-Optimizing Autonomous Domain Agent v2", () => {
  it("validates acyclic plan DAGs, rejects cycles, and verifies HMAC-SHA256 checksums", () => {
    const order = validateAcyclicPlanGraph([
      { id: "a", action: "fetch", dependsOn: [] },
      { id: "b", action: "analyze", dependsOn: ["a"] },
      { id: "c", action: "emit", dependsOn: ["b"] },
    ]);
    assert.deepEqual(order, ["a", "b", "c"]);

    assert.throws(
      () =>
        validateAcyclicPlanGraph([
          { id: "a", action: "fetch", dependsOn: ["b"] },
          { id: "b", action: "analyze", dependsOn: ["a"] },
        ]),
      (err: unknown) => (err as { code?: string }).code === "PLAN_GRAPH_CYCLE",
    );

    const payload = { teamId: "team_a", goal: "audit" };
    const sig = signAgentRunChecksum(payload, TEST_SECRET);
    assert.equal(verifyAgentRunChecksum(payload, sig, TEST_SECRET), true);
    assert.equal(
      verifyAgentRunChecksum(
        { ...payload, goal: "tampered" },
        sig,
        TEST_SECRET,
      ),
      false,
    );
  });

  it("enforces step budgets, idempotency, 409 optimistic locking, and tenant isolation", async () => {
    const { client, calls } = makeFakePrisma();
    const repo = new PrismaAutonomousAgentRepository(async () => client);
    const service = new AutonomousAgentService(repo, {
      secretOverride: TEST_SECRET,
    });

    const created = await service.createRun(
      {
        teamId: "team_a",
        idempotencyKey: "run-1",
        goalSummary: "Audit stale links",
        maxSteps: 4,
        spinUpMs: 420,
        planNodes: [
          { id: "n1", action: "scan", dependsOn: [] },
          { id: "n2", action: "report", dependsOn: ["n1"] },
        ],
      },
      "user_1",
    );
    assert.equal(created.idempotentReplay, false);
    assert.equal(
      created.event.type,
      "com.signet.r35.self_optimizing_autonomous_domain_agent_v2.v1",
    );

    const replay = await service.createRun(
      {
        teamId: "team_a",
        idempotencyKey: "run-1",
        goalSummary: "Audit stale links",
        maxSteps: 4,
        spinUpMs: 420,
        planNodes: [
          { id: "n1", action: "scan", dependsOn: [] },
          { id: "n2", action: "report", dependsOn: ["n1"] },
        ],
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, created.record.id);

    const other = await service.listRuns({ teamId: "team_b", limit: 10 });
    assert.equal(other.items.length, 0);

    await assert.rejects(
      () =>
        service.updateRun({
          teamId: "team_a",
          id: created.record.id,
          expectedVersion: 9,
          status: "RUNNING",
          stepsExecuted: 1,
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 409,
    );

    await assert.rejects(
      () =>
        service.updateRun({
          teamId: "team_a",
          id: created.record.id,
          expectedVersion: 1,
          status: "RUNNING",
          stepsExecuted: 99,
        }),
      (err: unknown) =>
        (err as { code?: string }).code === "STEP_BUDGET_EXCEEDED",
    );

    const updated = await service.updateRun({
      teamId: "team_a",
      id: created.record.id,
      expectedVersion: 1,
      status: "COMPLETED",
      stepsExecuted: 2,
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "COMPLETED");

    const del = await service.deleteRun("team_a", created.record.id);
    assert.equal(del.deleted, true);
    assert.ok(calls.includes("create"));
    assert.ok(calls.includes("updateMany"));
    assert.ok(calls.includes("deleteMany"));
  });

  it("opens per-tenant circuit breaker after 5 failures and enforces 429 rate limits", async () => {
    const repo = new PrismaAutonomousAgentRepository(async () => {
      throw new Error("DB down");
    });
    const rlService = new AutonomousAgentService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 2,
    });
    await assert.rejects(() =>
      rlService.listRuns({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(() =>
      rlService.listRuns({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(
      () => rlService.listRuns({ teamId: "team_rl", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 429,
    );

    const cbService = new AutonomousAgentService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 20,
    });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() =>
        cbService.listRuns({ teamId: "team_cb", limit: 5 }),
      );
    }
    assert.equal(cbService.isDegraded("team_cb"), true);
    await assert.rejects(
      () => cbService.listRuns({ teamId: "team_cb", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 503,
    );
  });

  it("handles REST routes (201/200/400/401/403/409) with Cache-Control: no-store", async () => {
    const { client } = makeFakePrisma();
    const service = new AutonomousAgentService(
      new PrismaAutonomousAgentRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const unauth = await handleGetAutonomousAgent(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/autonomous-agent?teamId=team_a",
      ),
      { service, authDeps: makeAuthDeps(null) },
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("cache-control"), "no-store");

    const bad = await handleGetAutonomousAgent(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/autonomous-agent",
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(bad.status, 400);

    const forbidden = await handlePostAutonomousAgent(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/autonomous-agent",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "run-r1",
            goalSummary: "Audit links",
            planNodes: [{ id: "n1", action: "scan", dependsOn: [] }],
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("MEMBER") },
    );
    assert.equal(forbidden.status, 403);

    const created = await handlePostAutonomousAgent(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/autonomous-agent",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "run-r1",
            goalSummary: "Audit links",
            planNodes: [{ id: "n1", action: "scan", dependsOn: [] }],
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(created.status, 201);
    const body = (await created.json()) as { item: { id: string } };

    const conflict = await handlePatchAutonomousAgent(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/autonomous-agent",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: body.item.id,
            expectedVersion: 5,
            status: "COMPLETED",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(conflict.status, 409);

    const del = await handleDeleteAutonomousAgent(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/autonomous-agent?teamId=team_a&id=${body.item.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(del.status, 200);
  });
});
