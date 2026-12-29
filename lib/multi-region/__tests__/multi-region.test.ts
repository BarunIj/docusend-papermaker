import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  handleDeleteMultiRegion,
  handleGetMultiRegion,
  handlePatchMultiRegion,
  handlePostMultiRegion,
} from "@/app/api/v2/docusend_papermaker/multi-region/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  createRegionalShardSchema,
  evaluateTtfbSla,
  getMultiRegionSigningSecret,
  MULTI_REGION_EVENT_TYPE,
  MultiRegionError,
  MultiRegionService,
  signShardAuditChecksum,
  validateRegionRouting,
  verifyShardAuditChecksum,
  type CreateRegionalShardRecordData,
  type ListRegionalShardsFilter,
  type MultiRegionRepository,
  type RegionalShardRecord,
  type UpdateRegionalShardRecordData,
} from "@/lib/multi-region";

const TEST_SIGNING_SECRET = "test-signing-secret-r35-f36-minimum-16-chars";

class MockPrismaMultiRegionRepository implements MultiRegionRepository {
  public readonly rows = new Map<string, RegionalShardRecord>();
  public readonly calls: string[] = [];
  private sequence = 0;

  async findById(
    teamId: string,
    id: string,
  ): Promise<RegionalShardRecord | null> {
    this.calls.push(`regionalShardDirectory.findFirst:${teamId}:${id}`);
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return { ...row, replicaRegions: [...row.replicaRegions] };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<RegionalShardRecord | null> {
    this.calls.push(
      `regionalShardDirectory.findUnique:${teamId}:${idempotencyKey}`,
    );
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return { ...row, replicaRegions: [...row.replicaRegions] };
      }
    }
    return null;
  }

  async listByTeam(
    filter: ListRegionalShardsFilter,
  ): Promise<RegionalShardRecord[]> {
    this.calls.push(`regionalShardDirectory.findMany:${filter.teamId}`);
    const results: RegionalShardRecord[] = [];
    for (const row of this.rows.values()) {
      if (row.teamId !== filter.teamId) continue;
      if (filter.homeRegion && row.homeRegion !== filter.homeRegion) continue;
      if (filter.status && row.status !== filter.status) continue;
      results.push({ ...row, replicaRegions: [...row.replicaRegions] });
    }
    return results.slice(0, filter.limit ?? 50);
  }

  async create(
    data: CreateRegionalShardRecordData,
  ): Promise<RegionalShardRecord> {
    this.sequence += 1;
    const id = `shard_${this.sequence}`;
    this.calls.push(`regionalShardDirectory.create:${data.teamId}:${id}`);
    const now = new Date();
    const record: RegionalShardRecord = {
      id,
      ...data,
      replicaRegions: [...data.replicaRegions],
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(id, record);
    return { ...record, replicaRegions: [...record.replicaRegions] };
  }

  async updateWithVersion(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    data: UpdateRegionalShardRecordData;
  }): Promise<RegionalShardRecord | null> {
    this.calls.push(
      `regionalShardDirectory.updateMany:${params.teamId}:${params.id}:v${params.expectedVersion}`,
    );
    const existing = this.rows.get(params.id);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: RegionalShardRecord = {
      ...existing,
      ...params.data,
      replicaRegions: [...params.data.replicaRegions],
      updatedAt: new Date(),
    };
    this.rows.set(params.id, updated);
    return { ...updated, replicaRegions: [...updated.replicaRegions] };
  }

  async delete(params: {
    teamId: string;
    id: string;
    expectedVersion?: number;
  }): Promise<boolean> {
    this.calls.push(
      `regionalShardDirectory.deleteMany:${params.teamId}:${params.id}`,
    );
    const existing = this.rows.get(params.id);
    if (!existing || existing.teamId !== params.teamId) return false;
    if (
      params.expectedVersion !== undefined &&
      existing.version !== params.expectedVersion
    ) {
      return false;
    }
    this.rows.delete(params.id);
    return true;
  }
}

function makeAuthDeps(options: {
  sessionUserId?: string | null;
  role?: string;
  status?: string;
  blockedAt?: Date | null;
  teamId?: string;
}): AuthDependencies {
  return {
    getSessionUserId: async () =>
      options.sessionUserId === undefined
        ? "user_admin_1"
        : options.sessionUserId,
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_userId, requestedTeamId) => {
      if (options.teamId && requestedTeamId !== options.teamId) {
        return null;
      }
      return {
        role: options.role ?? "ADMIN",
        status: options.status ?? "ACTIVE",
        blockedAt: options.blockedAt ?? null,
      };
    },
  };
}

describe("R35-F36 multi-region validation & SLA", () => {
  it("validates home + replica routing and rejects invalid configs", () => {
    assert.doesNotThrow(() =>
      validateRegionRouting("us-east-1", ["eu-west-1", "ap-southeast-1"]),
    );

    assert.throws(
      () => validateRegionRouting("us-east-1", ["us-east-1", "eu-west-1"]),
      (error: unknown) =>
        error instanceof MultiRegionError && error.code === "HOME_IN_REPLICAS",
    );

    assert.throws(
      () => validateRegionRouting("us-east-1", ["eu-west-1", "eu-west-1"]),
      (error: unknown) =>
        error instanceof MultiRegionError &&
        error.code === "DUPLICATE_REPLICA_REGION",
    );

    const parsed = createRegionalShardSchema.safeParse({
      teamId: "team_1",
      idempotencyKey: "idem_1",
      homeRegion: "us-east-1",
      replicaRegions: ["eu-west-1"],
      ttfbP95Ms: 42,
    });
    assert.equal(parsed.success, true);
  });

  it("enforces <80ms global P95 TTFB SLA for ACTIVE_ACTIVE shards", async () => {
    assert.equal(evaluateTtfbSla(79), true);
    assert.equal(evaluateTtfbSla(80), false);
    assert.equal(evaluateTtfbSla(120), false);

    const repository = new MockPrismaMultiRegionRepository();
    const service = new MultiRegionService({
      repository,
      signingSecret: TEST_SIGNING_SECRET,
    });

    await assert.rejects(
      () =>
        service.createShard(
          {
            teamId: "team_1",
            idempotencyKey: "idem_slow",
            homeRegion: "us-east-1",
            replicaRegions: ["eu-west-1"],
            ttfbP95Ms: 85,
            status: "ACTIVE_ACTIVE",
          },
          "user_1",
        ),
      (error: unknown) =>
        error instanceof MultiRegionError &&
        error.httpStatus === 400 &&
        error.code === "TTFB_SLA_VIOLATION",
    );

    const degraded = await service.createShard(
      {
        teamId: "team_1",
        idempotencyKey: "idem_degraded",
        homeRegion: "us-east-1",
        replicaRegions: ["eu-west-1"],
        ttfbP95Ms: 120,
        status: "DEGRADED",
      },
      "user_1",
    );
    assert.equal(degraded.slaCompliant, false);
    assert.equal(degraded.record.status, "DEGRADED");
  });
});

describe("R35-F36 HMAC-SHA256 crypto", () => {
  it("computes deterministic HMAC-SHA256 checksums and detects tampering", () => {
    const input = {
      teamId: "team_1",
      idempotencyKey: "idem_crypto",
      homeRegion: "us-east-1",
      replicaRegions: ["ap-south-1", "eu-west-1"],
      ttfbP95Ms: 45,
      status: "ACTIVE_ACTIVE" as const,
      version: 1,
      payloadJson: { b: 2, a: 1 },
    };

    const sig1 = signShardAuditChecksum(input, TEST_SIGNING_SECRET);
    const sig2 = signShardAuditChecksum(
      {
        ...input,
        replicaRegions: ["eu-west-1", "ap-south-1"],
        payloadJson: { a: 1, b: 2 },
      },
      TEST_SIGNING_SECRET,
    );

    assert.equal(sig1, sig2);
    assert.equal(sig1.length, 64);
    assert.equal(
      verifyShardAuditChecksum(input, sig1, TEST_SIGNING_SECRET),
      true,
    );
    assert.equal(
      verifyShardAuditChecksum(
        { ...input, ttfbP95Ms: 99 },
        sig1,
        TEST_SIGNING_SECRET,
      ),
      false,
    );
  });

  it("throws EnvConfigError when signing secret env vars are missing", () => {
    const originalMulti = process.env.MULTI_REGION_SIGNING_SECRET;
    const originalDocusend = process.env.DOCUSEND_SIGNING_SECRET;
    const originalNextAuth = process.env.NEXTAUTH_SECRET;
    delete process.env.MULTI_REGION_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    try {
      assert.throws(() => getMultiRegionSigningSecret(), EnvConfigError);
    } finally {
      if (originalMulti !== undefined) {
        process.env.MULTI_REGION_SIGNING_SECRET = originalMulti;
      }
      if (originalDocusend !== undefined) {
        process.env.DOCUSEND_SIGNING_SECRET = originalDocusend;
      }
      if (originalNextAuth !== undefined) {
        process.env.NEXTAUTH_SECRET = originalNextAuth;
      }
    }
  });
});

describe("R35-F36 resilience, idempotency, locking, tenant isolation", () => {
  it("deduplicates idempotent creates, enforces 409 optimistic lock, and isolates tenants", async () => {
    const repository = new MockPrismaMultiRegionRepository();
    const service = new MultiRegionService({
      repository,
      signingSecret: TEST_SIGNING_SECRET,
    });

    const first = await service.createShard(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem_alpha_1",
        homeRegion: "us-east-1",
        replicaRegions: ["eu-west-1"],
        ttfbP95Ms: 40,
      },
      "user_1",
    );
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.event.type, MULTI_REGION_EVENT_TYPE);
    assert.equal(first.event.specversion, "1.0");

    const replay = await service.createShard(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem_alpha_1",
        homeRegion: "us-east-1",
        replicaRegions: ["eu-west-1"],
        ttfbP95Ms: 40,
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, first.record.id);

    // Cross-tenant lookup cannot see team_alpha shard
    await assert.rejects(
      () => service.getShardById("team_beta", first.record.id),
      (error: unknown) =>
        error instanceof MultiRegionError && error.httpStatus === 404,
    );

    // Update succeeds with matching version
    const updated = await service.updateShard(
      {
        id: first.record.id,
        teamId: "team_alpha",
        expectedVersion: 1,
        status: "FAILOVER",
      },
      "user_1",
    );
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "FAILOVER");

    // Stale expectedVersion triggers 409
    await assert.rejects(
      () =>
        service.updateShard(
          {
            id: first.record.id,
            teamId: "team_alpha",
            expectedVersion: 1,
            status: "DRAINING",
          },
          "user_1",
        ),
      (error: unknown) =>
        error instanceof MultiRegionError &&
        error.httpStatus === 409 &&
        error.code === "VERSION_CONFLICT",
    );

    assert.ok(
      repository.calls.some((call) =>
        call.startsWith("regionalShardDirectory.create:team_alpha"),
      ),
    );
    assert.ok(
      repository.calls.some((call) =>
        call.startsWith("regionalShardDirectory.updateMany:team_alpha"),
      ),
    );
  });

  it("opens circuit breaker after 5 failures within 30s and returns 503", async () => {
    let nowMs = 1_000_000;
    const failingRepo: MultiRegionRepository = {
      async findById() {
        throw new Error("DB unavailable");
      },
      async findByIdempotencyKey() {
        throw new Error("DB unavailable");
      },
      async listByTeam() {
        throw new Error("DB unavailable");
      },
      async create() {
        throw new Error("DB unavailable");
      },
      async updateWithVersion() {
        throw new Error("DB unavailable");
      },
      async delete() {
        throw new Error("DB unavailable");
      },
    };
    const service = new MultiRegionService({
      repository: failingRepo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      signingSecret: TEST_SIGNING_SECRET,
      now: () => nowMs,
    });

    for (let i = 0; i < 5; i += 1) {
      nowMs += 1_000;
      await assert.rejects(() => service.listShards({ teamId: "team_cb" }));
    }

    await assert.rejects(
      () => service.listShards({ teamId: "team_cb" }),
      (error: unknown) =>
        error instanceof MultiRegionError &&
        error.httpStatus === 503 &&
        error.code === "CIRCUIT_OPEN",
    );
  });

  it("enforces token-bucket rate limiter returning 429", async () => {
    const repository = new MockPrismaMultiRegionRepository();
    const service = new MultiRegionService({
      repository,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.1),
      signingSecret: TEST_SIGNING_SECRET,
      now: () => 2_000_000,
    });

    await service.listShards({ teamId: "team_rl" });
    await assert.rejects(
      () => service.listShards({ teamId: "team_rl" }),
      (error: unknown) =>
        error instanceof MultiRegionError &&
        error.httpStatus === 429 &&
        error.code === "RATE_LIMITED" &&
        (error.retryAfterSec ?? 0) >= 1,
    );
  });
});

describe("R35-F36 route handlers", () => {
  it("supports 201/200/400/401/403/409 with Cache-Control: no-store", async () => {
    const repository = new MockPrismaMultiRegionRepository();
    const service = new MultiRegionService({
      repository,
      signingSecret: TEST_SIGNING_SECRET,
    });
    const adminAuth = makeAuthDeps({ role: "ADMIN", teamId: "team_1" });
    const memberAuth = makeAuthDeps({ role: "MEMBER", teamId: "team_1" });
    const unauth = makeAuthDeps({ sessionUserId: null });

    // 401 Unauthenticated
    const unauthRes = await handleGetMultiRegion(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/multi-region?teamId=team_1",
      ),
      { service, authDeps: unauth },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 Spoofed header rejected
    const spoofRes = await handleGetMultiRegion(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/multi-region?teamId=team_1",
        {
          headers: { "x-tenant-id": "team_evil" },
        },
      ),
      { service, authDeps: adminAuth },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 403 Insufficient role on POST
    const forbiddenPostRes = await handlePostMultiRegion(
      new Request("http://localhost/api/v2/docusend_papermaker/multi-region", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          idempotencyKey: "idem_member",
          homeRegion: "us-east-1",
          replicaRegions: ["eu-west-1"],
          ttfbP95Ms: 42,
        }),
      }),
      { service, authDeps: memberAuth },
    );
    assert.equal(forbiddenPostRes.status, 403);
    assert.equal(forbiddenPostRes.headers.get("cache-control"), "no-store");

    // 400 SLA violation
    const badRes = await handlePostMultiRegion(
      new Request("http://localhost/api/v2/docusend_papermaker/multi-region", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          idempotencyKey: "idem_bad",
          homeRegion: "us-east-1",
          replicaRegions: ["eu-west-1"],
          ttfbP95Ms: 95,
          status: "ACTIVE_ACTIVE",
        }),
      }),
      { service, authDeps: adminAuth },
    );
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 201 Created
    const createRes = await handlePostMultiRegion(
      new Request("http://localhost/api/v2/docusend_papermaker/multi-region", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          idempotencyKey: "idem_create_1",
          homeRegion: "us-east-1",
          replicaRegions: ["eu-west-1", "ap-southeast-1"],
          ttfbP95Ms: 44,
        }),
      }),
      { service, authDeps: adminAuth },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      shard: RegionalShardRecord;
    };
    const shardId = createdBody.shard.id;

    // 200 GET list
    const listRes = await handleGetMultiRegion(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/multi-region?teamId=team_1",
      ),
      { service, authDeps: memberAuth },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    // 200 PATCH
    const patchRes = await handlePatchMultiRegion(
      new Request("http://localhost/api/v2/docusend_papermaker/multi-region", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: shardId,
          teamId: "team_1",
          expectedVersion: 1,
          status: "FAILOVER",
        }),
      }),
      { service, authDeps: adminAuth },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 409 Conflict
    const conflictRes = await handlePatchMultiRegion(
      new Request("http://localhost/api/v2/docusend_papermaker/multi-region", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: shardId,
          teamId: "team_1",
          expectedVersion: 1,
          status: "DRAINING",
        }),
      }),
      { service, authDeps: adminAuth },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 DELETE
    const deleteRes = await handleDeleteMultiRegion(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/multi-region?id=${shardId}&teamId=team_1&expectedVersion=2`,
        { method: "DELETE" },
      ),
      { service, authDeps: adminAuth },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
