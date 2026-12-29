import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  handleDeleteCiQuality,
  handleGetCiQuality,
  handlePatchCiQuality,
  handlePostCiQuality,
  type CiQualityHandlerDeps,
} from "@/app/api/v2/docusend_papermaker/ci-quality/handlers";
import {
  CI_QUALITY_CLOUD_EVENT_TYPE,
  CiQualityService,
  InMemoryCiQualityRepository,
  PrismaCiQualityRepository,
  type CiQualityRepository,
  type PrismaCiQualityClient,
  type PrismaCiQualitySnapshotRow,
} from "@/lib/ci-quality";

const TEST_SECRET = "test-ci-quality-signing-secret-r35-f15-32chars";
const BASE_URL = "https://docusend.local/api/v2/docusend_papermaker/ci-quality";

function createAuthDeps(
  role: "ADMIN" | "MANAGER" | "MEMBER" = "ADMIN",
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_actor_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_userId, _teamId) => ({
      role,
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

function createHandlerDeps(
  role: "ADMIN" | "MANAGER" | "MEMBER" = "ADMIN",
  options?: {
    service?: CiQualityService;
    authOverrides?: Partial<AuthDependencies>;
  },
): CiQualityHandlerDeps {
  return {
    service:
      options?.service ??
      new CiQualityService({
        repository: new InMemoryCiQualityRepository(),
      }),
    authDeps: createAuthDeps(role, options?.authOverrides),
  };
}

describe("Feature R35-F15 — Automated Contract, Load & Regression CI Suite", () => {
  const originalEnv = {
    DOCUSEND_CI_QUALITY_SIGNING_SECRET:
      process.env.DOCUSEND_CI_QUALITY_SIGNING_SECRET,
    DOCUSEND_SIGNING_SECRET: process.env.DOCUSEND_SIGNING_SECRET,
    NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
  };

  beforeEach(() => {
    process.env.DOCUSEND_CI_QUALITY_SIGNING_SECRET = TEST_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it("PrismaCiQualityRepository invokes Prisma delegate methods accurately", async () => {
    const calls: Array<{ method: string; args: unknown }> = [];
    const now = new Date("2026-12-18T12:00:00.000Z");

    const sampleRow: PrismaCiQualitySnapshotRow = {
      id: "snap_prisma_1",
      teamId: "team_1",
      idempotencyKey: "idem_prisma_1",
      suiteName: "contract-regression",
      passCount: 40,
      failCount: 0,
      idorFuzzScore: 100,
      p95LatencyMs: 120,
      status: "PASSED",
      version: 1,
      auditChecksum: "abc123",
      payloadJson: { gateReasons: [] },
      createdByUserId: "user_1",
      createdAt: now,
      updatedAt: now,
    };

    const mockPrisma: PrismaCiQualityClient = {
      ciQualitySnapshot: {
        async findFirst(args) {
          calls.push({ method: "findFirst", args });
          return sampleRow;
        },
        async findUnique(args) {
          calls.push({ method: "findUnique", args });
          return sampleRow;
        },
        async findMany(args) {
          calls.push({ method: "findMany", args });
          return [sampleRow];
        },
        async create(args) {
          calls.push({ method: "create", args });
          return sampleRow;
        },
        async updateMany(args) {
          calls.push({ method: "updateMany", args });
          return { count: 1 };
        },
        async deleteMany(args) {
          calls.push({ method: "deleteMany", args });
          return { count: 1 };
        },
      },
    };

    const repo = new PrismaCiQualityRepository(mockPrisma);

    const created = await repo.create({
      teamId: "team_1",
      idempotencyKey: "idem_prisma_1",
      suiteName: "contract-regression",
      passCount: 40,
      failCount: 0,
      idorFuzzScore: 100,
      p95LatencyMs: 120,
      status: "PASSED",
      version: 1,
      auditChecksum: "abc123",
      payloadJson: { gateReasons: [] },
      createdByUserId: "user_1",
    });
    assert.equal(created.id, "snap_prisma_1");
    assert.equal(created.createdAt, now.toISOString());

    const byId = await repo.findById("team_1", "snap_prisma_1");
    assert.equal(byId?.id, "snap_prisma_1");

    const byIdem = await repo.findByIdempotencyKey("team_1", "idem_prisma_1");
    assert.equal(byIdem?.idempotencyKey, "idem_prisma_1");

    const listed = await repo.listByTeam({
      teamId: "team_1",
      suiteName: "contract-regression",
      status: "PASSED",
      limit: 10,
    });
    assert.equal(listed.length, 1);

    const updated = await repo.updateWithVersion({
      teamId: "team_1",
      id: "snap_prisma_1",
      expectedVersion: 1,
      suiteName: "contract-regression",
      passCount: 42,
      failCount: 0,
      idorFuzzScore: 100,
      p95LatencyMs: 110,
      status: "PASSED",
      nextVersion: 2,
      auditChecksum: "def456",
      payloadJson: { gateReasons: [] },
    });
    assert.ok(updated);

    const deleted = await repo.deleteById("team_1", "snap_prisma_1", 2);
    assert.equal(deleted, true);

    assert.deepEqual(
      calls.map((c) => c.method),
      [
        "create",
        "findFirst",
        "findUnique",
        "findMany",
        "updateMany",
        "findFirst",
        "deleteMany",
      ],
    );
  });

  it("supports positive CRUD, IDOR fuzz scoring, fail-closed gating, idempotency, and CloudEvents 1.0", async () => {
    const deps = createHandlerDeps("ADMIN");

    // 1. POST passing snapshot with full IDOR block matrix
    const createReq = new Request(BASE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team_alpha",
        idempotencyKey: "run-001",
        suiteName: "r35-full-suite",
        passCount: 120,
        failCount: 0,
        p95LatencyMs: 185,
        commitSha: "a1b2c3d4",
        branch: "main",
        idorMatrix: [
          {
            endpoint: "/api/v2/docusend_papermaker/ci-quality",
            vector: "cross-tenant-id",
            blocked: true,
            httpStatus: 403,
          },
          {
            endpoint: "/api/v2/docusend_papermaker/ci-quality",
            vector: "spoofed-x-tenant-id",
            blocked: true,
            httpStatus: 403,
          },
        ],
        contractChecks: [{ name: "openapi-contract", passed: true }],
      }),
    });

    const createRes = await handlePostCiQuality(createReq, deps);
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createBody = await createRes.json();

    assert.equal(createBody.idempotentReplay, false);
    assert.equal(createBody.checksumValid, true);
    assert.equal(createBody.snapshot.status, "PASSED");
    assert.equal(createBody.snapshot.idorFuzzScore, 100);
    assert.equal(createBody.snapshot.version, 1);

    // Verify CloudEvents 1.0 envelope
    assert.equal(createBody.cloudEvent.specversion, "1.0");
    assert.equal(createBody.cloudEvent.type, CI_QUALITY_CLOUD_EVENT_TYPE);
    assert.equal(createBody.cloudEvent.datacontenttype, "application/json");
    assert.equal(createBody.cloudEvent.data.action, "created");
    assert.equal(createBody.cloudEvent.data.snapshotId, createBody.snapshot.id);

    // 2. Idempotency replay returns 200 with same snapshot ID
    const replayReq = new Request(BASE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team_alpha",
        idempotencyKey: "run-001",
        suiteName: "r35-full-suite",
        passCount: 120,
        failCount: 0,
        p95LatencyMs: 185,
      }),
    });
    const replayRes = await handlePostCiQuality(replayReq, deps);
    assert.equal(replayRes.status, 200);
    const replayBody = await replayRes.json();
    assert.equal(replayBody.idempotentReplay, true);
    assert.equal(replayBody.snapshot.id, createBody.snapshot.id);
    assert.equal(replayBody.cloudEvent.data.action, "replayed");

    // 3. POST failing snapshot (IDOR fuzz leak 75% -> fail-closed FAILED)
    const leakReq = new Request(BASE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team_alpha",
        idempotencyKey: "run-002-idor-leak",
        suiteName: "r35-idor-fuzz",
        passCount: 30,
        failCount: 0,
        p95LatencyMs: 140,
        idorMatrix: [
          { endpoint: "/a", vector: "v1", blocked: true, httpStatus: 403 },
          { endpoint: "/b", vector: "v2", blocked: true, httpStatus: 403 },
          { endpoint: "/c", vector: "v3", blocked: true, httpStatus: 403 },
          { endpoint: "/d", vector: "v4", blocked: false, httpStatus: 200 },
        ],
      }),
    });
    const leakRes = await handlePostCiQuality(leakReq, deps);
    assert.equal(leakRes.status, 201);
    const leakBody = await leakRes.json();
    assert.equal(leakBody.snapshot.idorFuzzScore, 75);
    assert.equal(leakBody.snapshot.status, "FAILED");

    // 4. GET list
    const listRes = await handleGetCiQuality(
      new Request(`${BASE_URL}?teamId=team_alpha`, { method: "GET" }),
      deps,
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");
    const listBody = await listRes.json();
    assert.equal(listBody.summary.total, 2);
    assert.equal(listBody.summary.passed, 1);
    assert.equal(listBody.summary.failed, 1);
    assert.equal(listBody.summary.checksumMismatchCount, 0);

    // 5. PATCH update with optimistic locking (fail-closed latency breach)
    const patchRes = await handlePatchCiQuality(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: createBody.snapshot.id,
          expectedVersion: 1,
          p95LatencyMs: 920,
        }),
      }),
      deps,
    );
    assert.equal(patchRes.status, 200);
    const patchBody = await patchRes.json();
    assert.equal(patchBody.snapshot.version, 2);
    assert.equal(patchBody.snapshot.status, "FAILED");
    assert.equal(patchBody.cloudEvent.data.action, "updated");

    // 6. DELETE snapshot
    const deleteRes = await handleDeleteCiQuality(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: createBody.snapshot.id,
          expectedVersion: 2,
        }),
      }),
      deps,
    );
    assert.equal(deleteRes.status, 200);
    const deleteBody = await deleteRes.json();
    assert.equal(deleteBody.deleted, true);
    assert.equal(deleteBody.cloudEvent.data.action, "deleted");
  });

  it("streams SSE progress frames when Accept: text/event-stream or ?stream=true is set", async () => {
    const deps = createHandlerDeps("ADMIN");

    const postSseRes = await handlePostCiQuality(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify({
          teamId: "team_sse",
          idempotencyKey: "sse-001",
          suiteName: "sse-suite",
          passCount: 12,
          failCount: 0,
          p95LatencyMs: 95,
        }),
      }),
      deps,
    );

    assert.equal(postSseRes.status, 201);
    assert.match(
      postSseRes.headers.get("content-type") ?? "",
      /^text\/event-stream/,
    );
    assert.equal(postSseRes.headers.get("cache-control"), "no-store");
    const postSseText = await postSseRes.text();
    assert.match(postSseText, /event: progress/);
    assert.match(postSseText, /event: completed/);
    assert.match(postSseText, new RegExp(CI_QUALITY_CLOUD_EVENT_TYPE));

    const getSseRes = await handleGetCiQuality(
      new Request(`${BASE_URL}?teamId=team_sse&stream=true`, {
        method: "GET",
      }),
      deps,
    );
    assert.equal(getSseRes.status, 200);
    assert.match(
      getSseRes.headers.get("content-type") ?? "",
      /^text\/event-stream/,
    );
    const getSseText = await getSseRes.text();
    assert.match(getSseText, /event: completed/);
  });

  it("returns 400 on Zod validation errors and invalid JSON", async () => {
    const deps = createHandlerDeps("ADMIN");

    const badJsonRes = await handlePostCiQuality(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-json",
      }),
      deps,
    );
    assert.equal(badJsonRes.status, 400);

    const zodRes = await handlePostCiQuality(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "bad-001",
          suiteName: "",
          passCount: -5,
          failCount: 0,
          p95LatencyMs: 100,
        }),
      }),
      deps,
    );
    assert.equal(zodRes.status, 400);
    const body = await zodRes.json();
    assert.equal(body.error.code, "VALIDATION_ERROR");
  });

  it("returns 401 when unauthenticated and 403 on spoofed headers or insufficient RBAC role", async () => {
    // 401 unauthenticated
    const unauthDeps = createHandlerDeps("ADMIN", {
      authOverrides: {
        getSessionUserId: async () => null,
      },
    });
    const unauthRes = await handleGetCiQuality(
      new Request(`${BASE_URL}?teamId=team_alpha`, { method: "GET" }),
      unauthDeps,
    );
    assert.equal(unauthRes.status, 401);

    // 403 spoofed header
    const adminDeps = createHandlerDeps("ADMIN");
    const spoofedRes = await handleGetCiQuality(
      new Request(`${BASE_URL}?teamId=team_alpha`, {
        method: "GET",
        headers: { "x-tenant-id": "team_evil" },
      }),
      adminDeps,
    );
    assert.equal(spoofedRes.status, 403);
    const spoofedBody = await spoofedRes.json();
    assert.equal(spoofedBody.error.code, "SPOOFED_AUTH_HEADER_REJECTED");

    // 403 RBAC: MEMBER cannot DELETE or PATCH
    const memberDeps = createHandlerDeps("MEMBER");
    const memberPatchRes = await handlePatchCiQuality(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: "snap_1",
          expectedVersion: 1,
          p95LatencyMs: 100,
        }),
      }),
      memberDeps,
    );
    assert.equal(memberPatchRes.status, 403);
    const memberBody = await memberPatchRes.json();
    assert.equal(memberBody.error.code, "INSUFFICIENT_ROLE");
  });

  it("returns 404 on missing snapshot and 409 on optimistic locking version conflict", async () => {
    const deps = createHandlerDeps("ADMIN");

    const notFoundRes = await handleGetCiQuality(
      new Request(`${BASE_URL}?teamId=team_alpha&id=missing_id`, {
        method: "GET",
      }),
      deps,
    );
    assert.equal(notFoundRes.status, 404);

    const createRes = await handlePostCiQuality(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "lock-001",
          suiteName: "lock-suite",
          passCount: 10,
          failCount: 0,
          p95LatencyMs: 80,
        }),
      }),
      deps,
    );
    const created = await createRes.json();

    const conflictRes = await handlePatchCiQuality(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: created.snapshot.id,
          expectedVersion: 99,
          p95LatencyMs: 90,
        }),
      }),
      deps,
    );
    assert.equal(conflictRes.status, 409);
    const conflictBody = await conflictRes.json();
    assert.equal(conflictBody.error.code, "OPTIMISTIC_LOCK_CONFLICT");
  });

  it("returns 429 when per-tenant token bucket rate limiter is exhausted", async () => {
    const service = new CiQualityService({
      repository: new InMemoryCiQualityRepository(),
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.01),
    });
    const deps = createHandlerDeps("ADMIN", { service });

    const first = await handleGetCiQuality(
      new Request(`${BASE_URL}?teamId=team_rl`, { method: "GET" }),
      deps,
    );
    assert.equal(first.status, 200);

    const second = await handleGetCiQuality(
      new Request(`${BASE_URL}?teamId=team_rl`, { method: "GET" }),
      deps,
    );
    assert.equal(second.status, 429);
    assert.ok(Number(second.headers.get("retry-after")) >= 1);
  });

  it("returns 503 when per-tenant sliding window circuit breaker opens", async () => {
    const failingRepo: CiQualityRepository = {
      async findById() {
        throw new Error("DB_CONN_LOST");
      },
      async findByIdempotencyKey() {
        throw new Error("DB_CONN_LOST");
      },
      async listByTeam() {
        throw new Error("DB_CONN_LOST");
      },
      async create() {
        throw new Error("DB_CONN_LOST");
      },
      async updateWithVersion() {
        throw new Error("DB_CONN_LOST");
      },
      async deleteById() {
        throw new Error("DB_CONN_LOST");
      },
    };

    const service = new CiQualityService({
      repository: failingRepo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(2, 30_000, 60_000),
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
    });
    const deps = createHandlerDeps("ADMIN", { service });

    const first = await handleGetCiQuality(
      new Request(`${BASE_URL}?teamId=team_cb`, { method: "GET" }),
      deps,
    );
    assert.equal(first.status, 503);

    const second = await handleGetCiQuality(
      new Request(`${BASE_URL}?teamId=team_cb`, { method: "GET" }),
      deps,
    );
    assert.equal(second.status, 503);

    const third = await handleGetCiQuality(
      new Request(`${BASE_URL}?teamId=team_cb`, { method: "GET" }),
      deps,
    );
    assert.equal(third.status, 503);
    const thirdBody = await third.json();
    assert.equal(thirdBody.error.code, "CIRCUIT_BREAKER_OPEN");
  });

  it("fails closed with 500 ENV_CONFIG_ERROR when signing secret env vars are missing", async () => {
    delete process.env.DOCUSEND_CI_QUALITY_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    const deps = createHandlerDeps("ADMIN");
    const res = await handlePostCiQuality(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_secret",
          idempotencyKey: "no-secret-001",
          suiteName: "secret-check",
          passCount: 5,
          failCount: 0,
          p95LatencyMs: 50,
        }),
      }),
      deps,
    );

    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.error.code, "ENV_CONFIG_ERROR");
  });
});
