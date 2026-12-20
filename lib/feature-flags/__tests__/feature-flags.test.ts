import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { beforeEach, describe, it } from "node:test";

import {
  handleDeleteFeatureFlags,
  handleGetFeatureFlags,
  handlePatchFeatureFlags,
  handlePostFeatureFlags,
} from "@/app/api/v2/docusend_papermaker/feature-flags/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  FEATURE_FLAGS_EVENT_TYPE,
  FEATURE_FLAGS_FEATURE_ID,
  FeatureFlagsError,
  FeatureFlagsService,
  InMemoryFeatureFlagsRepository,
  type PrismaClientLike,
  PrismaFeatureFlagsRepository,
  computeAssignmentAuditChecksum,
  computeStickyBucketScore,
  resolveDeterministicVariant,
  verifyAssignmentAuditChecksum,
} from "@/lib/feature-flags";

const TEST_SIGNING_SECRET = "r35-f25-test-signing-secret-at-least-32-chars";

function createAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_admin_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F25 Feature Flags SDK — crypto & deterministic bucketing", () => {
  it("computes deterministic SHA-256 sticky bucket scores in 0..99", () => {
    const teamId = "team_alpha";
    const flagKey = "new_viewer_ui";
    const subjectKey = "subject_42";

    const expected =
      createHash("sha256")
        .update(`${teamId}:${flagKey}:${subjectKey}`, "utf8")
        .digest()
        .readUInt32BE(0) % 100;

    const first = computeStickyBucketScore(teamId, flagKey, subjectKey);
    const second = computeStickyBucketScore(teamId, flagKey, subjectKey);

    assert.equal(first, expected);
    assert.equal(second, expected);
    assert.ok(first >= 0 && first <= 99);
  });

  it("resolves rollout variants deterministically across boundary percentages", () => {
    assert.equal(resolveDeterministicVariant(0, 0), "control");
    assert.equal(resolveDeterministicVariant(99, 0), "control");
    assert.equal(resolveDeterministicVariant(0, 100), "treatment");
    assert.equal(resolveDeterministicVariant(99, 100), "treatment");
    assert.equal(resolveDeterministicVariant(24, 25, "v2", "v1"), "v2");
    assert.equal(resolveDeterministicVariant(25, 25, "v2", "v1"), "v1");
  });

  it("computes and verifies HMAC-SHA256 audit checksums and rejects tampering", () => {
    const payload = {
      teamId: "team_alpha",
      idempotencyKey: "idem_1",
      flagKey: "smart_search",
      subjectKey: "user_99",
      variant: "treatment",
      rolloutPct: 50,
      bucketScore: 12,
      status: "ACTIVE" as const,
      version: 1,
    };

    const checksum = computeAssignmentAuditChecksum(
      payload,
      TEST_SIGNING_SECRET,
    );
    assert.equal(checksum.length, 64);
    assert.equal(
      verifyAssignmentAuditChecksum(payload, checksum, TEST_SIGNING_SECRET),
      true,
    );
    assert.equal(
      verifyAssignmentAuditChecksum(
        { ...payload, rolloutPct: 90 },
        checksum,
        TEST_SIGNING_SECRET,
      ),
      false,
    );
  });

  it("throws EnvConfigError when no signing secret is configured", () => {
    const prevFeature = process.env.FEATURE_FLAGS_SIGNING_SECRET;
    const prevDocu = process.env.DOCUSEND_SIGNING_SECRET;
    const prevNextAuth = process.env.NEXTAUTH_SECRET;
    delete process.env.FEATURE_FLAGS_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    try {
      assert.throws(
        () =>
          computeAssignmentAuditChecksum({
            teamId: "team_alpha",
            idempotencyKey: "idem_no_secret",
            flagKey: "flag_a",
            subjectKey: "sub_a",
            variant: "control",
            rolloutPct: 10,
            bucketScore: 55,
            status: "ACTIVE",
            version: 1,
          }),
        (err: unknown) => err instanceof EnvConfigError,
      );
    } finally {
      if (prevFeature !== undefined)
        process.env.FEATURE_FLAGS_SIGNING_SECRET = prevFeature;
      if (prevDocu !== undefined)
        process.env.DOCUSEND_SIGNING_SECRET = prevDocu;
      if (prevNextAuth !== undefined)
        process.env.NEXTAUTH_SECRET = prevNextAuth;
    }
  });
});

describe("R35-F25 Feature Flags SDK — service resilience, idempotency, locking & tenant isolation", () => {
  let repo: InMemoryFeatureFlagsRepository;
  let service: FeatureFlagsService;

  beforeEach(() => {
    repo = new InMemoryFeatureFlagsRepository();
    service = new FeatureFlagsService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });
  });

  it("deduplicates writes by (teamId, idempotencyKey) and emits CloudEvents 1.0", async () => {
    const first = await service.assignFeatureFlag({
      teamId: "team_1",
      idempotencyKey: "idem_dedup_1",
      flagKey: "ai_summary",
      subjectKey: "org_7",
      rolloutPct: 100,
      createdByUserId: "user_1",
    });

    assert.equal(first.replayed, false);
    assert.equal(first.assignment.variant, "treatment");
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, FEATURE_FLAGS_EVENT_TYPE);
    assert.equal(first.event.data.featureId, FEATURE_FLAGS_FEATURE_ID);

    const replay = await service.assignFeatureFlag({
      teamId: "team_1",
      idempotencyKey: "idem_dedup_1",
      flagKey: "ai_summary",
      subjectKey: "org_7",
      rolloutPct: 100,
      createdByUserId: "user_1",
    });

    assert.equal(replay.replayed, true);
    assert.equal(replay.assignment.id, first.assignment.id);
    assert.equal(replay.assignment.version, 1);
  });

  it("enforces optimistic locking with 409 VERSION_CONFLICT", async () => {
    const created = await service.assignFeatureFlag({
      teamId: "team_1",
      idempotencyKey: "idem_lock_1",
      flagKey: "pdf_watermark",
      subjectKey: "org_9",
      rolloutPct: 20,
      createdByUserId: "user_1",
    });

    const updated = await service.updateAssignment(
      {
        teamId: "team_1",
        id: created.assignment.id,
        expectedVersion: 1,
        rolloutPct: 100,
        status: "ROLLED_OUT",
      },
      "user_1",
    );
    assert.equal(updated.assignment.version, 2);
    assert.equal(updated.assignment.rolloutPct, 100);
    assert.equal(updated.assignment.status, "ROLLED_OUT");

    await assert.rejects(
      () =>
        service.updateAssignment(
          {
            teamId: "team_1",
            id: created.assignment.id,
            expectedVersion: 1,
            rolloutPct: 50,
          },
          "user_1",
        ),
      (err: unknown) =>
        err instanceof FeatureFlagsError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );
  });

  it("enforces strict tenant isolation across reads, updates, and deletes", async () => {
    const created = await service.assignFeatureFlag({
      teamId: "team_a",
      idempotencyKey: "idem_iso_1",
      flagKey: "beta_editor",
      subjectKey: "sub_1",
      rolloutPct: 50,
      createdByUserId: "user_a",
    });

    const teamBList = await service.listAssignments({ teamId: "team_b" });
    assert.equal(teamBList.items.length, 0);

    await assert.rejects(
      () =>
        service.updateAssignment(
          {
            teamId: "team_b",
            id: created.assignment.id,
            expectedVersion: 1,
            rolloutPct: 80,
          },
          "user_b",
        ),
      (err: unknown) =>
        err instanceof FeatureFlagsError && err.httpStatus === 404,
    );

    await assert.rejects(
      () =>
        service.deleteAssignment(
          { teamId: "team_b", id: created.assignment.id },
          "user_b",
        ),
      (err: unknown) =>
        err instanceof FeatureFlagsError && err.httpStatus === 404,
    );
  });

  it("enforces token-bucket rate limiting with 429 and retryAfterSec", async () => {
    const limitedService = new FeatureFlagsService({
      repository: repo,
      rateLimiter: new TenantTokenBucketRateLimiter(2, 1),
      signingSecret: TEST_SIGNING_SECRET,
      nowMs: () => 1_700_000_000_000,
    });

    await limitedService.listAssignments({ teamId: "team_rate" });
    await limitedService.listAssignments({ teamId: "team_rate" });

    await assert.rejects(
      () => limitedService.listAssignments({ teamId: "team_rate" }),
      (err: unknown) =>
        err instanceof FeatureFlagsError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMIT_EXCEEDED" &&
        typeof err.retryAfterSec === "number" &&
        err.retryAfterSec >= 1,
    );
  });

  it("opens sliding-window circuit breaker after 5 failures within 30s and degrades reads gracefully", async () => {
    const failingRepo: InMemoryFeatureFlagsRepository =
      new InMemoryFeatureFlagsRepository();
    failingRepo.listByTeam = async () => {
      throw new Error("Simulated database outage");
    };

    let now = 1_700_000_000_000;
    const cbService = new FeatureFlagsService({
      repository: failingRepo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      signingSecret: TEST_SIGNING_SECRET,
      nowMs: () => now,
    });

    for (let i = 0; i < 4; i++) {
      now += 1_000;
      await assert.rejects(
        () => cbService.listAssignments({ teamId: "team_cb" }),
        (err: unknown) =>
          err instanceof FeatureFlagsError && err.httpStatus === 503,
      );
    }

    now += 1_000;
    const fifthRead = await cbService.listAssignments({ teamId: "team_cb" });
    assert.equal(fifthRead.degraded, true);
    assert.equal(fifthRead.circuitOpen, true);
    assert.deepEqual(fifthRead.items, []);

    await assert.rejects(
      () =>
        cbService.assignFeatureFlag({
          teamId: "team_cb",
          idempotencyKey: "idem_cb_write",
          flagKey: "flag_cb",
          subjectKey: "sub_cb",
          createdByUserId: "user_1",
        }),
      (err: unknown) =>
        err instanceof FeatureFlagsError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_BREAKER_OPEN",
    );
  });
});

describe("R35-F25 Feature Flags SDK — PrismaFeatureFlagsRepository mock calls", () => {
  it("delegates CRUD and optimistic locking queries to prisma.experimentAssignment", async () => {
    const calls: string[] = [];
    const now = new Date();
    const baseRow = {
      id: "row_1",
      teamId: "team_prisma",
      idempotencyKey: "idem_prisma_1",
      flagKey: "flag_prisma",
      subjectKey: "sub_prisma",
      variant: "treatment",
      rolloutPct: 50,
      bucketScore: 10,
      status: "ACTIVE",
      version: 1,
      auditChecksum: "abc123",
      payloadJson: { source: "test" },
      createdByUserId: "user_p",
      createdAt: now,
      updatedAt: now,
    };

    const mockPrisma: PrismaClientLike = {
      experimentAssignment: {
        findFirst: async (args) => {
          calls.push(`findFirst:${JSON.stringify(args.where)}`);
          return baseRow;
        },
        findUnique: async (args) => {
          calls.push(
            `findUnique:${args.where.teamId_idempotencyKey.teamId}:${args.where.teamId_idempotencyKey.idempotencyKey}`,
          );
          return baseRow;
        },
        findMany: async (args) => {
          calls.push(`findMany:${JSON.stringify(args.where)}`);
          return [baseRow];
        },
        create: async (args) => {
          calls.push(`create:${String(args.data.flagKey)}`);
          return baseRow;
        },
        updateMany: async (args) => {
          calls.push(`updateMany:${JSON.stringify(args.where)}`);
          return { count: 1 };
        },
        deleteMany: async (args) => {
          calls.push(`deleteMany:${JSON.stringify(args.where)}`);
          return { count: 1 };
        },
      },
    };

    const prismaRepo = new PrismaFeatureFlagsRepository(mockPrisma);

    const created = await prismaRepo.create({
      teamId: baseRow.teamId,
      idempotencyKey: baseRow.idempotencyKey,
      flagKey: baseRow.flagKey,
      subjectKey: baseRow.subjectKey,
      variant: baseRow.variant,
      rolloutPct: baseRow.rolloutPct,
      bucketScore: baseRow.bucketScore,
      status: "ACTIVE",
      version: 1,
      auditChecksum: baseRow.auditChecksum,
      payloadJson: { source: "test" },
      createdByUserId: baseRow.createdByUserId,
    });
    assert.equal(created.id, "row_1");

    const byIdem = await prismaRepo.findByIdempotencyKey(
      "team_prisma",
      "idem_prisma_1",
    );
    assert.equal(byIdem?.flagKey, "flag_prisma");

    const list = await prismaRepo.listByTeam({
      teamId: "team_prisma",
      flagKey: "flag_prisma",
    });
    assert.equal(list.length, 1);

    const updated = await prismaRepo.updateWithOptimisticLock({
      teamId: "team_prisma",
      id: "row_1",
      expectedVersion: 1,
      variant: "treatment",
      rolloutPct: 80,
      status: "ACTIVE",
      nextVersion: 2,
      auditChecksum: "def456",
      payloadJson: { source: "test" },
    });
    assert.ok(updated);

    const deleted = await prismaRepo.deleteById("team_prisma", "row_1");
    assert.equal(deleted, true);

    assert.ok(calls.some((c) => c.startsWith("create:flag_prisma")));
    assert.ok(calls.some((c) => c === "findUnique:team_prisma:idem_prisma_1"));
    assert.ok(calls.some((c) => c.startsWith("findMany:")));
    assert.ok(calls.some((c) => c.includes('"version":1')));
    assert.ok(calls.some((c) => c.startsWith("deleteMany:")));
  });
});

describe("R35-F25 Feature Flags SDK — API route handlers", () => {
  let repo: InMemoryFeatureFlagsRepository;
  let service: FeatureFlagsService;
  let authDeps: AuthDependencies;

  beforeEach(() => {
    repo = new InMemoryFeatureFlagsRepository();
    service = new FeatureFlagsService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });
    authDeps = createAuthDeps();
  });

  it("handles POST (201), idempotent replay (200), GET (200), PATCH (200 & 409), and DELETE (200) with Cache-Control: no-store", async () => {
    const postReq = new Request(
      "http://localhost:3000/api/v2/docusend_papermaker/feature-flags",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "idem_http_1",
        },
        body: JSON.stringify({
          teamId: "team_http",
          flagKey: "esign_v3",
          subjectKey: "org_http",
          rolloutPct: 100,
        }),
      },
    );

    const postRes = await handlePostFeatureFlags(postReq, {
      service,
      authDeps,
    });
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const postBody = (await postRes.json()) as {
      assignment: { id: string; version: number; variant: string };
      replayed: boolean;
      event: { type: string };
    };
    assert.equal(postBody.replayed, false);
    assert.equal(postBody.assignment.variant, "treatment");
    assert.equal(postBody.event.type, FEATURE_FLAGS_EVENT_TYPE);

    const replayRes = await handlePostFeatureFlags(
      new Request(
        "http://localhost:3000/api/v2/docusend_papermaker/feature-flags",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "idem_http_1",
          },
          body: JSON.stringify({
            teamId: "team_http",
            flagKey: "esign_v3",
            subjectKey: "org_http",
            rolloutPct: 100,
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.headers.get("cache-control"), "no-store");

    const getRes = await handleGetFeatureFlags(
      new Request(
        "http://localhost:3000/api/v2/docusend_papermaker/feature-flags?teamId=team_http",
        { method: "GET" },
      ),
      { service, authDeps },
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");
    const getBody = (await getRes.json()) as {
      items: Array<{ id: string }>;
      degraded: boolean;
    };
    assert.equal(getBody.items.length, 1);
    assert.equal(getBody.degraded, false);

    const patchRes = await handlePatchFeatureFlags(
      new Request(
        "http://localhost:3000/api/v2/docusend_papermaker/feature-flags",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_http",
            id: postBody.assignment.id,
            expectedVersion: 1,
            rolloutPct: 0,
            status: "PAUSED",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    const conflictRes = await handlePatchFeatureFlags(
      new Request(
        "http://localhost:3000/api/v2/docusend_papermaker/feature-flags",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_http",
            id: postBody.assignment.id,
            expectedVersion: 1,
            rolloutPct: 50,
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    const deleteRes = await handleDeleteFeatureFlags(
      new Request(
        `http://localhost:3000/api/v2/docusend_papermaker/feature-flags?teamId=team_http&id=${encodeURIComponent(postBody.assignment.id)}`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });

  it("returns 400 on invalid inputs, 401 when unauthenticated, and 403 on spoofed headers or insufficient role", async () => {
    const badReq = await handleGetFeatureFlags(
      new Request(
        "http://localhost:3000/api/v2/docusend_papermaker/feature-flags",
        { method: "GET" },
      ),
      { service, authDeps },
    );
    assert.equal(badReq.status, 400);
    assert.equal(badReq.headers.get("cache-control"), "no-store");

    const unauthRes = await handleGetFeatureFlags(
      new Request(
        "http://localhost:3000/api/v2/docusend_papermaker/feature-flags?teamId=team_http",
        { method: "GET" },
      ),
      {
        service,
        authDeps: createAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    const spoofedRes = await handleGetFeatureFlags(
      new Request(
        "http://localhost:3000/api/v2/docusend_papermaker/feature-flags?teamId=team_http",
        {
          method: "GET",
          headers: { "x-tenant-id": "team_spoofed" },
        },
      ),
      { service, authDeps },
    );
    assert.equal(spoofedRes.status, 403);
    assert.equal(spoofedRes.headers.get("cache-control"), "no-store");

    const memberWriteRes = await handlePostFeatureFlags(
      new Request(
        "http://localhost:3000/api/v2/docusend_papermaker/feature-flags",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_http",
            flagKey: "flag_member_blocked",
            subjectKey: "sub_1",
            rolloutPct: 50,
          }),
        },
      ),
      {
        service,
        authDeps: createAuthDeps({
          findUserTeamMembership: async () => ({
            role: "MEMBER",
            status: "ACTIVE",
            blockedAt: null,
          }),
        }),
      },
    );
    assert.equal(memberWriteRes.status, 403);
    assert.equal(memberWriteRes.headers.get("cache-control"), "no-store");
  });
});
