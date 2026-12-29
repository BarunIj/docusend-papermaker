import assert from "node:assert/strict";
import test from "node:test";

import {
  handleCreateHardeningRun,
  handleDeleteHardeningRun,
  handleListHardeningRuns,
  handleUpdateHardeningRun,
} from "@/app/api/v2/docusend_papermaker/zero-to-1500-automated-test-hardening/handlers";
import { type AuthDependencies } from "@/lib/api/v2/docusend-auth";
import { computeHardeningChecksum, verifyHardeningChecksum } from "../crypto";
import { type TestHardeningRepository } from "../repository";
import { TestHardeningService, validateAndSortTestDag } from "../service";
import {
  TestHardeningError,
  type HardeningRunStatus,
  type TestHardeningCheckpointRecord,
  type TestHardeningRunRecord,
} from "../types";

const TEST_SECRET = "r35-f01-test-secret-0123456789abcdef";

class InMemoryHardeningRepo implements TestHardeningRepository {
  private runs = new Map<string, TestHardeningRunRecord>();
  private checkpoints = new Map<string, TestHardeningCheckpointRecord[]>();
  private seq = 1;

  async findByIdempotencyKey(teamId: string, idempotencyKey: string) {
    for (const run of this.runs.values()) {
      if (run.teamId === teamId && run.idempotencyKey === idempotencyKey) {
        return run;
      }
    }
    return null;
  }

  async createRun(
    record: Omit<TestHardeningRunRecord, "id" | "createdAt" | "updatedAt">,
  ) {
    const now = new Date();
    const created: TestHardeningRunRecord = {
      ...record,
      id: `run_${this.seq++}`,
      createdAt: now,
      updatedAt: now,
    };
    this.runs.set(created.id, created);
    this.checkpoints.set(created.id, []);
    return created;
  }

  async getRun(teamId: string, runId: string) {
    const run = this.runs.get(runId);
    if (!run || run.teamId !== teamId) return null;
    return run;
  }

  async listRuns(teamId: string) {
    return Array.from(this.runs.values()).filter((r) => r.teamId === teamId);
  }

  async updateRunWithVersion(params: {
    teamId: string;
    runId: string;
    expectedVersion: number;
    status: HardeningRunStatus;
    passedCount: number;
    failedCount: number;
    skippedCount: number;
    auditChecksum: string;
  }) {
    const existing = this.runs.get(params.runId);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: TestHardeningRunRecord = {
      ...existing,
      status: params.status,
      passedCount: params.passedCount,
      failedCount: params.failedCount,
      skippedCount: params.skippedCount,
      auditChecksum: params.auditChecksum,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.runs.set(updated.id, updated);
    return updated;
  }

  async createCheckpoint(
    record: Omit<TestHardeningCheckpointRecord, "id" | "createdAt">,
  ) {
    const cp: TestHardeningCheckpointRecord = {
      ...record,
      id: `cp_${this.seq++}`,
      createdAt: new Date(),
    };
    const list = this.checkpoints.get(record.runId) ?? [];
    list.push(cp);
    this.checkpoints.set(record.runId, list);
    return cp;
  }

  async listCheckpoints(teamId: string, runId: string) {
    return (this.checkpoints.get(runId) ?? []).filter(
      (c) => c.teamId === teamId,
    );
  }

  async deleteRunCascade(teamId: string, runId: string) {
    const existing = this.runs.get(runId);
    if (!existing || existing.teamId !== teamId) return false;
    this.runs.delete(runId);
    this.checkpoints.delete(runId);
    return true;
  }
}

function makeAuthDeps(
  role: "ADMIN" | "MANAGER" | "MEMBER" = "ADMIN",
  teamId = "team_a",
): Partial<AuthDependencies> {
  return {
    getSessionUserId: async () => "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_u, t) =>
      t === teamId ? { role, status: "ACTIVE", blockedAt: null } : null,
  };
}

test("R35-F01 positive: topological DAG sort, idempotent create, HMAC-SHA256 verification", async () => {
  const repo = new InMemoryHardeningRepo();
  const service = new TestHardeningService(repo, TEST_SECRET);

  const dagNodes = [
    { id: "e2e", suite: "e2e", dependsOn: ["unit", "api"] },
    { id: "unit", suite: "unit", dependsOn: [] },
    { id: "api", suite: "api", dependsOn: ["unit"] },
  ];

  const first = await service.createRun({
    teamId: "team_a",
    idempotencyKey: "idem-001",
    suiteName: "core-ci",
    dagNodes,
    createdByUserId: "user_1",
  });

  assert.equal(first.idempotentReplay, false);
  assert.deepEqual(first.executionOrder, ["unit", "api", "e2e"]);
  assert.equal(service.verifyRunIntegrity(first.run), true);

  const replay = await service.createRun({
    teamId: "team_a",
    idempotencyKey: "idem-001",
    suiteName: "core-ci",
    dagNodes,
    createdByUserId: "user_1",
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.run.id, first.run.id);
});

test("R35-F01 negative: cyclic DAG rejected with 400 CYCLIC_DAG", () => {
  assert.throws(
    () =>
      validateAndSortTestDag([
        { id: "a", suite: "a", dependsOn: ["b"] },
        { id: "b", suite: "b", dependsOn: ["a"] },
      ]),
    (err: unknown) =>
      err instanceof TestHardeningError &&
      err.httpStatus === 400 &&
      err.code === "CYCLIC_DAG",
  );
});

test("R35-F01 negative: tampered HMAC-SHA256 checksum fails verification", () => {
  const sig = computeHardeningChecksum({ a: 1 }, TEST_SECRET);
  assert.equal(verifyHardeningChecksum({ a: 1 }, sig, TEST_SECRET), true);
  assert.equal(verifyHardeningChecksum({ a: 2 }, sig, TEST_SECRET), false);
});

test("R35-F01 negative: per-tenant degraded mode isolation (degrading team_a does not affect team_b)", async () => {
  const repo = new InMemoryHardeningRepo();
  const service = new TestHardeningService(repo, TEST_SECRET);

  service.setTenantDegradedMode("team_a", true);
  const resA = await service.createRun({
    teamId: "team_a",
    idempotencyKey: "k-a",
    suiteName: "suite-a",
    dagNodes: [{ id: "u", suite: "unit", dependsOn: [] }],
    createdByUserId: "u1",
  });
  const resB = await service.createRun({
    teamId: "team_b",
    idempotencyKey: "k-b",
    suiteName: "suite-b",
    dagNodes: [{ id: "u", suite: "unit", dependsOn: [] }],
    createdByUserId: "u2",
  });

  assert.equal(resA.run.status, "DEGRADED_FALLBACK");
  assert.equal(resA.fallback?.degraded_fallback_used, true);
  assert.equal(resB.run.status, "QUEUED");
  assert.equal(resB.fallback, undefined);
});

test("R35-F01 negative: optimistic locking throws 409 VERSION_CONFLICT on stale version", async () => {
  const repo = new InMemoryHardeningRepo();
  const service = new TestHardeningService(repo, TEST_SECRET);

  const { run } = await service.createRun({
    teamId: "team_a",
    idempotencyKey: "k-lock",
    suiteName: "lock-suite",
    dagNodes: [{ id: "u", suite: "unit", dependsOn: [] }],
    createdByUserId: "u1",
  });

  const updated = await service.updateRunStatus({
    teamId: "team_a",
    runId: run.id,
    expectedVersion: 1,
    status: "PASSED",
    passedCount: 42,
    failedCount: 0,
    skippedCount: 0,
  });
  assert.equal(updated.version, 2);

  await assert.rejects(
    () =>
      service.updateRunStatus({
        teamId: "team_a",
        runId: run.id,
        expectedVersion: 1,
        status: "FAILED",
        passedCount: 1,
        failedCount: 1,
        skippedCount: 0,
      }),
    (err: unknown) =>
      err instanceof TestHardeningError &&
      err.httpStatus === 409 &&
      err.code === "VERSION_CONFLICT",
  );
});

test("R35-F01 negative: cascade delete purges checkpoints and prevents resurrection", async () => {
  const repo = new InMemoryHardeningRepo();
  const service = new TestHardeningService(repo, TEST_SECRET);

  const { run } = await service.createRun({
    teamId: "team_a",
    idempotencyKey: "k-del",
    suiteName: "del-suite",
    dagNodes: [{ id: "u", suite: "unit", dependsOn: [] }],
    createdByUserId: "u1",
  });
  await service.recordCheckpoint({
    teamId: "team_a",
    runId: run.id,
    nodeId: "u",
    status: "PASSED",
  });

  await service.deleteRun("team_a", run.id);
  await assert.rejects(
    () => service.getRun("team_a", run.id),
    (err: unknown) =>
      err instanceof TestHardeningError && err.httpStatus === 404,
  );
  assert.deepEqual(await repo.listCheckpoints("team_a", run.id), []);
});

test("R35-F01 API positive & negative: auth 401, spoofed header 403, MEMBER write 403, ADMIN 201/200", async () => {
  const repo = new InMemoryHardeningRepo();
  const service = new TestHardeningService(repo, TEST_SECRET);
  const baseUrl =
    "https://app.docusend.local/api/v2/docusend_papermaker/zero-to-1500-automated-test-hardening";

  // 401 unauthenticated
  const unauthRes = await handleListHardeningRuns(
    new Request(`${baseUrl}?teamId=team_a`),
    {
      service,
      authDeps: {
        getSessionUserId: async () => null,
        findRestrictedToken: async () => null,
      },
    },
  );
  assert.equal(unauthRes.status, 401);

  // 403 spoofed header
  const spoofRes = await handleListHardeningRuns(
    new Request(`${baseUrl}?teamId=team_a`, {
      headers: { "x-actor-roles": "ADMIN" },
    }),
    { service, authDeps: makeAuthDeps("ADMIN", "team_a") },
  );
  assert.equal(spoofRes.status, 403);

  // 403 MEMBER write downgrade
  const memberPost = await handleCreateHardeningRun(
    new Request(baseUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "api-k1",
      },
      body: JSON.stringify({
        teamId: "team_a",
        suiteName: "api-suite",
        dagNodes: [{ id: "u", suite: "unit", dependsOn: [] }],
      }),
    }),
    { service, authDeps: makeAuthDeps("MEMBER", "team_a") },
  );
  assert.equal(memberPost.status, 403);

  // 201 ADMIN create -> 200 PATCH -> 200 DELETE
  const createRes = await handleCreateHardeningRun(
    new Request(baseUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "api-k2",
      },
      body: JSON.stringify({
        teamId: "team_a",
        suiteName: "api-suite",
        dagNodes: [{ id: "u", suite: "unit", dependsOn: [] }],
      }),
    }),
    { service, authDeps: makeAuthDeps("ADMIN", "team_a") },
  );
  assert.equal(createRes.status, 201);
  const createdBody = (await createRes.json()) as {
    run: { id: string; version: number };
  };

  const patchRes = await handleUpdateHardeningRun(
    new Request(baseUrl, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team_a",
        runId: createdBody.run.id,
        expectedVersion: 1,
        status: "PASSED",
        passedCount: 10,
        failedCount: 0,
        skippedCount: 0,
      }),
    }),
    { service, authDeps: makeAuthDeps("ADMIN", "team_a") },
  );
  assert.equal(patchRes.status, 200);

  const delRes = await handleDeleteHardeningRun(
    new Request(`${baseUrl}?teamId=team_a&runId=${createdBody.run.id}`, {
      method: "DELETE",
    }),
    { service, authDeps: makeAuthDeps("ADMIN", "team_a") },
  );
  assert.equal(delRes.status, 200);
});
