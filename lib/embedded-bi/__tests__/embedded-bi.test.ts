import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  EMBEDDED_BI_EVENT_TYPE,
  EMBEDDED_BI_FEATURE_ID,
  EmbeddedBiService,
  EmbeddedBiServiceError,
  InMemoryEmbeddedBiRepository,
  PrismaEmbeddedBiRepository,
  computeAuditChecksum,
  hashEmbedToken,
  mintEmbedJwt,
  verifyAuditChecksum,
  verifyEmbedJwt,
  type PrismaClientLike,
} from "@/lib/embedded-bi";
import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/embedded-bi/handlers";

const TEST_SECRET = "super-secret-embedded-bi-signing-key-2026";
const BASE_URL =
  "https://app.docusend.test/api/v2/docusend_papermaker/embedded-bi";

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_admin_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_userId: string, _teamId: string) => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F23 Embedded BI crypto & JWT verification", () => {
  it("mints, hashes, and verifies a short-lived HS256 embed JWT", () => {
    const nowMs = Date.UTC(2026, 11, 18, 12, 0, 0);
    const minted = mintEmbedJwt({
      teamId: "team_alpha",
      userId: "user_1",
      scheduleId: "rpt_123",
      dashboardSlug: "executive-kpi",
      ttlSeconds: 180,
      nowMs,
      secret: TEST_SECRET,
    });

    assert.equal(minted.token.split(".").length, 3);
    assert.equal(minted.tokenHash, hashEmbedToken(minted.token));
    assert.equal(minted.tokenHash.length, 64);

    const validResult = verifyEmbedJwt({
      token: minted.token,
      expectedTeamId: "team_alpha",
      expectedDashboardSlug: "executive-kpi",
      nowMs: nowMs + 60_000,
      secret: TEST_SECRET,
    });
    assert.equal(validResult.valid, true);
    if (validResult.valid) {
      assert.equal(validResult.claims.tid, "team_alpha");
      assert.equal(validResult.claims.slug, "executive-kpi");
      assert.equal(validResult.claims.fid, EMBEDDED_BI_FEATURE_ID);
    }

    const expiredResult = verifyEmbedJwt({
      token: minted.token,
      expectedTeamId: "team_alpha",
      nowMs: nowMs + 181_000,
      secret: TEST_SECRET,
    });
    assert.deepEqual(expiredResult, { valid: false, reason: "TOKEN_EXPIRED" });

    const wrongTeam = verifyEmbedJwt({
      token: minted.token,
      expectedTeamId: "team_beta",
      nowMs: nowMs + 10_000,
      secret: TEST_SECRET,
    });
    assert.deepEqual(wrongTeam, { valid: false, reason: "TEAM_MISMATCH" });

    const tampered = `${minted.token.slice(0, -4)}XXXX`;
    const tamperedResult = verifyEmbedJwt({
      token: tampered,
      nowMs: nowMs + 10_000,
      secret: TEST_SECRET,
    });
    assert.deepEqual(tamperedResult, {
      valid: false,
      reason: "INVALID_SIGNATURE",
    });
  });

  it("computes and verifies deterministic HMAC-SHA256 audit checksums and rejects short secrets", () => {
    const fields = {
      teamId: "team_alpha",
      idempotencyKey: "idem-001",
      dashboardSlug: "board-metrics",
      cronExpression: "0 9 * * 1",
      jwtTtlSeconds: 300,
      embedTokenHash: "a".repeat(64),
      status: "ACTIVE" as const,
      version: 1,
      payloadJson: { b: 2, a: 1 },
    };

    const checksum = computeAuditChecksum(fields, TEST_SECRET);
    assert.equal(checksum.length, 64);
    assert.equal(
      verifyAuditChecksum(
        { ...fields, payloadJson: { a: 1, b: 2 } },
        checksum,
        TEST_SECRET,
      ),
      true,
    );
    assert.equal(
      verifyAuditChecksum({ ...fields, version: 2 }, checksum, TEST_SECRET),
      false,
    );

    assert.throws(
      () =>
        mintEmbedJwt({
          teamId: "team_alpha",
          userId: "user_1",
          scheduleId: "rpt_1",
          dashboardSlug: "board-metrics",
          ttlSeconds: 120,
          secret: "too-short",
        }),
      EnvConfigError,
    );
  });
});

describe("R35-F23 EmbeddedBiService resilience, isolation, idempotency & locking", () => {
  it("deduplicates by idempotencyKey, enforces optimistic locking 409, and emits CloudEvents 1.0", async () => {
    const repo = new InMemoryEmbeddedBiRepository();
    const service = new EmbeddedBiService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const created = await service.createSchedule(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem-create-1",
        dashboardSlug: "executive-overview",
        cronExpression: "0 8 * * 1-5",
        jwtTtlSeconds: 240,
      },
      "user_1",
    );

    assert.equal(created.idempotentReplay, false);
    assert.ok(created.embedToken);
    assert.equal(created.event.specversion, "1.0");
    assert.equal(created.event.type, EMBEDDED_BI_EVENT_TYPE);
    assert.equal(created.data.version, 1);

    const verified = await service.verifyScheduleEmbedToken({
      teamId: "team_alpha",
      scheduleId: created.data.id,
      token: created.embedToken,
    });
    assert.equal(verified.valid, true);

    const replay = await service.createSchedule(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem-create-1",
        dashboardSlug: "executive-overview",
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.data.id, created.data.id);

    const updated = await service.updateSchedule(
      {
        teamId: "team_alpha",
        id: created.data.id,
        version: 1,
        status: "PAUSED",
      },
      "user_1",
    );
    assert.equal(updated.data.version, 2);
    assert.equal(updated.data.status, "PAUSED");

    await assert.rejects(
      () =>
        service.updateSchedule(
          {
            teamId: "team_alpha",
            id: created.data.id,
            version: 1,
            status: "ACTIVE",
          },
          "user_1",
        ),
      (err: unknown) =>
        err instanceof EmbeddedBiServiceError &&
        err.httpStatus === 409 &&
        err.code === "OPTIMISTIC_LOCK_CONFLICT",
    );

    // Tenant isolation: team_beta cannot access, update, or delete team_alpha's schedule
    const betaList = await service.listSchedules({ teamId: "team_beta" });
    assert.equal(betaList.data.count, 0);

    await assert.rejects(
      () =>
        service.updateSchedule(
          {
            teamId: "team_beta",
            id: created.data.id,
            version: 2,
            status: "REVOKED",
          },
          "user_2",
        ),
      (err: unknown) =>
        err instanceof EmbeddedBiServiceError && err.httpStatus === 404,
    );
  });

  it("enforces per-tenant token-bucket rate limiting (429) and sliding-window circuit breaker (5 fails / 30s -> 503)", async () => {
    const rateLimiter = new TenantTokenBucketRateLimiter(2, 0.01);
    const repo = new InMemoryEmbeddedBiRepository();
    const rateLimitedService = new EmbeddedBiService({
      repository: repo,
      rateLimiter,
      signingSecret: TEST_SECRET,
    });

    await rateLimitedService.listSchedules({ teamId: "team_rl" });
    await rateLimitedService.listSchedules({ teamId: "team_rl" });
    await assert.rejects(
      () => rateLimitedService.listSchedules({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof EmbeddedBiServiceError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMIT_EXCEEDED" &&
        typeof err.retryAfterSec === "number" &&
        err.retryAfterSec >= 1,
    );

    // Circuit breaker: 5 failures within 30s opens the breaker
    const failingRepo = new InMemoryEmbeddedBiRepository();
    failingRepo.listByTeam = async () => {
      throw new Error("Simulated database outage");
    };
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const cbService = new EmbeddedBiService({
      repository: failingRepo,
      circuitBreaker: breaker,
      signingSecret: TEST_SECRET,
    });

    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(
        () => cbService.listSchedules({ teamId: "team_cb" }),
        /Simulated database outage/,
      );
    }

    await assert.rejects(
      () => cbService.listSchedules({ teamId: "team_cb" }),
      (err: unknown) =>
        err instanceof EmbeddedBiServiceError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_BREAKER_OPEN",
    );
  });
});

describe("R35-F23 PrismaEmbeddedBiRepository delegate wiring", () => {
  it("invokes prisma.reportSchedule methods with tenant scoping and optimistic version locking", async () => {
    const calls: Array<{ method: string; args: unknown }> = [];
    const now = new Date();
    const sampleRow = {
      id: "rpt_prisma_1",
      teamId: "team_p1",
      idempotencyKey: "idem-p1",
      dashboardSlug: "exec-finance",
      cronExpression: "0 9 * * 1",
      jwtTtlSeconds: 300,
      embedTokenHash: "b".repeat(64),
      renderP95Ms: 110,
      status: "ACTIVE",
      version: 1,
      auditChecksum: "c".repeat(64),
      payloadJson: { region: "us" },
      createdByUserId: "user_p1",
      createdAt: now,
      updatedAt: now,
    };

    const mockPrisma: PrismaClientLike = {
      reportSchedule: {
        findMany: async (args) => {
          calls.push({ method: "findMany", args });
          return [sampleRow];
        },
        findFirst: async (args) => {
          calls.push({ method: "findFirst", args });
          return sampleRow;
        },
        findUnique: async (args) => {
          calls.push({ method: "findUnique", args });
          return sampleRow;
        },
        create: async (args) => {
          calls.push({ method: "create", args });
          return sampleRow;
        },
        updateMany: async (args) => {
          calls.push({ method: "updateMany", args });
          const where = args.where as { version?: number };
          return { count: where.version === 1 ? 1 : 0 };
        },
        deleteMany: async (args) => {
          calls.push({ method: "deleteMany", args });
          return { count: 1 };
        },
      },
    };

    const prismaRepo = new PrismaEmbeddedBiRepository(mockPrisma);

    const listed = await prismaRepo.listByTeam({ teamId: "team_p1" });
    assert.equal(listed.length, 1);

    const byKey = await prismaRepo.findByIdempotencyKey("team_p1", "idem-p1");
    assert.equal(byKey?.id, "rpt_prisma_1");

    const conflict = await prismaRepo.updateWithOptimisticLock({
      teamId: "team_p1",
      id: "rpt_prisma_1",
      expectedVersion: 99,
      data: { status: "PAUSED", auditChecksum: "d".repeat(64) },
    });
    assert.equal(conflict, null);

    const okUpdate = await prismaRepo.updateWithOptimisticLock({
      teamId: "team_p1",
      id: "rpt_prisma_1",
      expectedVersion: 1,
      data: { status: "PAUSED", auditChecksum: "d".repeat(64) },
    });
    assert.ok(okUpdate);

    const deleted = await prismaRepo.deleteById({
      teamId: "team_p1",
      id: "rpt_prisma_1",
      expectedVersion: 1,
    });
    assert.equal(deleted, true);

    const calledMethods = calls.map((c) => c.method);
    assert.ok(calledMethods.includes("findMany"));
    assert.ok(calledMethods.includes("findUnique"));
    assert.ok(calledMethods.includes("updateMany"));
    assert.ok(calledMethods.includes("findFirst"));
    assert.ok(calledMethods.includes("deleteMany"));
  });
});

describe("R35-F23 HTTP route handlers (200/201/400/401/403/409 + Cache-Control: no-store)", () => {
  it("handles full CRUD lifecycle and enforces auth, RBAC, anti-spoofing, and Cache-Control: no-store", async () => {
    const repo = new InMemoryEmbeddedBiRepository();
    const service = new EmbeddedBiService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const authDeps = makeAuthDeps();

    // 401 Unauthenticated
    const unauthRes = await handleGet(
      new Request(`${BASE_URL}?teamId=team_alpha`),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 Spoofed identity header rejected
    const spoofRes = await handleGet(
      new Request(`${BASE_URL}?teamId=team_alpha`, {
        headers: { "x-tenant-id": "team_evil" },
      }),
      { service, authDeps },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 403 Insufficient role (MEMBER cannot POST)
    const memberPostRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "idem-member-1",
          dashboardSlug: "sales-overview",
        }),
      }),
      {
        service,
        authDeps: makeAuthDeps({
          findUserTeamMembership: async () => ({
            role: "MEMBER",
            status: "ACTIVE",
            blockedAt: null,
          }),
        }),
      },
    );
    assert.equal(memberPostRes.status, 403);
    assert.equal(memberPostRes.headers.get("cache-control"), "no-store");

    // 400 Missing teamId & Validation error
    const missingTeamRes = await handleGet(new Request(BASE_URL), {
      service,
      authDeps,
    });
    assert.equal(missingTeamRes.status, 400);
    assert.equal(missingTeamRes.headers.get("cache-control"), "no-store");

    const invalidBodyRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "bad",
          dashboardSlug: "INVALID SLUG!",
        }),
      }),
      { service, authDeps },
    );
    assert.equal(invalidBodyRes.status, 400);
    assert.equal(invalidBodyRes.headers.get("cache-control"), "no-store");

    // 201 Created
    const createRes = await handlePost(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "idem-route-1",
          dashboardSlug: "exec-dashboard",
          cronExpression: "0 9 * * 1",
          jwtTtlSeconds: 300,
        }),
      }),
      { service, authDeps },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      data: { id: string; version: number };
      embedToken?: string;
    };
    assert.ok(createdBody.data.id);
    assert.ok(createdBody.embedToken);

    // 200 GET list
    const listRes = await handleGet(
      new Request(`${BASE_URL}?teamId=team_alpha`),
      { service, authDeps },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");
    const listBody = (await listRes.json()) as { data: { count: number } };
    assert.equal(listBody.data.count, 1);

    // 200 PATCH update
    const patchRes = await handlePatch(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: createdBody.data.id,
          version: 1,
          status: "PAUSED",
        }),
      }),
      { service, authDeps },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 409 Optimistic lock conflict
    const conflictRes = await handlePatch(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: createdBody.data.id,
          version: 1,
          status: "REVOKED",
        }),
      }),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 DELETE
    const deleteRes = await handleDelete(
      new Request(
        `${BASE_URL}?teamId=team_alpha&id=${encodeURIComponent(createdBody.data.id)}&version=2`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
