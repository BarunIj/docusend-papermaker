import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  handleCreateCleanroomStream,
  handleDeleteCleanroomStream,
  handleGetCleanroomStreams,
  handleUpdateCleanroomStream,
} from "@/app/api/v2/docusend_papermaker/cleanroom-browser-stream/handlers";
import {
  CLEANROOM_BROWSER_STREAM_EVENT_TYPE,
  CLEANROOM_BROWSER_STREAM_FEATURE_ID,
  CleanroomBrowserStreamService,
  type CleanroomBrowserStreamRecord,
  type CleanroomBrowserStreamRepository,
  type CreateRecordParams,
  type UpdateRecordParams,
  computeStreamAuditChecksum,
  evaluateStreamPolicy,
  resolveCleanroomStreamSigningSecret,
  verifyStreamAuditChecksum,
} from "../index";

const TEST_SECRET = "test-signing-secret-at-least-32-chars-long";

class InMemoryCleanroomStreamRepository implements CleanroomBrowserStreamRepository {
  private readonly rows = new Map<string, CleanroomBrowserStreamRecord>();
  private seq = 0;

  async findByTeam(
    teamId: string,
    dataroomId?: string,
  ): Promise<CleanroomBrowserStreamRecord[]> {
    return Array.from(this.rows.values()).filter(
      (r) =>
        r.teamId === teamId &&
        (dataroomId === undefined || r.dataroomId === dataroomId),
    );
  }

  async findById(
    id: string,
    teamId: string,
  ): Promise<CleanroomBrowserStreamRecord | null> {
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return row;
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<CleanroomBrowserStreamRecord | null> {
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return row;
      }
    }
    return null;
  }

  async create(
    params: CreateRecordParams,
  ): Promise<CleanroomBrowserStreamRecord> {
    this.seq += 1;
    const now = new Date();
    const record: CleanroomBrowserStreamRecord = {
      id: `stream_${this.seq}`,
      teamId: params.teamId,
      idempotencyKey: params.idempotencyKey,
      dataroomId: params.dataroomId,
      codec: params.codec,
      frameLatencyMs: params.frameLatencyMs,
      zeroClientCache: params.zeroClientCache,
      status: params.status,
      version: params.version,
      auditChecksum: params.auditChecksum,
      payloadJson: params.payloadJson,
      createdByUserId: params.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    return record;
  }

  async updateWithOptimisticLock(
    params: UpdateRecordParams,
  ): Promise<CleanroomBrowserStreamRecord | null> {
    const current = this.rows.get(params.id);
    if (
      !current ||
      current.teamId !== params.teamId ||
      current.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: CleanroomBrowserStreamRecord = {
      ...current,
      status: params.status,
      codec: params.codec,
      frameLatencyMs: params.frameLatencyMs,
      auditChecksum: params.auditChecksum,
      payloadJson: params.payloadJson,
      version: current.version + 1,
      updatedAt: new Date(),
    };
    this.rows.set(updated.id, updated);
    return updated;
  }

  async deleteById(id: string, teamId: string): Promise<boolean> {
    const current = this.rows.get(id);
    if (!current || current.teamId !== teamId) return false;
    this.rows.delete(id);
    return true;
  }
}

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F53 Ephemeral Clean-Room Browser Streaming", () => {
  it("enforces zeroClientCache=true, <80ms SLA, and adaptive WebP tile fallback", () => {
    assert.throws(
      () =>
        evaluateStreamPolicy({
          requestedCodec: "AV1",
          frameLatencyMs: 40,
          bandwidthKbps: 8000,
          zeroClientCache: false,
          tileSizePx: 256,
        }),
      (err: unknown) =>
        err instanceof Error &&
        "httpStatus" in err &&
        (err as { httpStatus: number }).httpStatus === 400,
    );

    const degraded = evaluateStreamPolicy({
      requestedCodec: "AV1",
      frameLatencyMs: 85,
      bandwidthKbps: 900,
      zeroClientCache: true,
      tileSizePx: 256,
    });
    assert.equal(degraded.effectiveCodec, "WEBP_TILE");
    assert.equal(degraded.effectiveStatus, "DEGRADED");
    assert.equal(degraded.payload.slaMet, false);
    assert.equal(degraded.payload.adaptiveFallbackApplied, true);
    assert.equal(degraded.payload.clientCachePolicy, "NO_STORE_ZERO_CACHE");
    assert.equal(degraded.payload.rawBytesExposed, false);

    const healthy = evaluateStreamPolicy({
      requestedCodec: "AV1",
      frameLatencyMs: 42,
      bandwidthKbps: 8000,
      zeroClientCache: true,
      tileSizePx: 256,
    });
    assert.equal(healthy.effectiveCodec, "AV1");
    assert.equal(healthy.effectiveStatus, "STREAMING");
    assert.equal(healthy.payload.slaMet, true);
    assert.equal(healthy.payload.adaptiveFallbackApplied, false);
  });

  it("computes and verifies HMAC-SHA256 audit checksums without hardcoded fallbacks", () => {
    const sample = {
      teamId: "team_a",
      idempotencyKey: "idem_1",
      dataroomId: "dr_1",
      codec: "AV1",
      frameLatencyMs: 45,
      zeroClientCache: true,
      status: "STREAMING",
      version: 1,
      createdByUserId: "user_1",
    };

    const hex = computeStreamAuditChecksum(sample, TEST_SECRET);
    assert.equal(hex.length, 64);
    assert.equal(verifyStreamAuditChecksum(sample, hex, TEST_SECRET), true);
    assert.equal(
      verifyStreamAuditChecksum(
        { ...sample, frameLatencyMs: 99 },
        hex,
        TEST_SECRET,
      ),
      false,
    );

    const saved = {
      CLEANROOM_BROWSER_STREAM_SIGNING_SECRET:
        process.env.CLEANROOM_BROWSER_STREAM_SIGNING_SECRET,
      DOCUSEND_SIGNING_SECRET: process.env.DOCUSEND_SIGNING_SECRET,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    };
    delete process.env.CLEANROOM_BROWSER_STREAM_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(
        () => resolveCleanroomStreamSigningSecret(),
        (err: unknown) => err instanceof EnvConfigError,
      );
    } finally {
      Object.assign(process.env, saved);
    }
  });

  it("supports idempotency, optimistic locking (409), tenant isolation, rate limit (429), and circuit breaker (503)", async () => {
    const repo = new InMemoryCleanroomStreamRepository();
    const rateLimiter = new TenantTokenBucketRateLimiter(10, 0);
    const circuitBreaker = new TenantSlidingWindowCircuitBreaker(
      5,
      30_000,
      15_000,
    );
    const service = new CleanroomBrowserStreamService({
      repository: repo,
      rateLimiter,
      circuitBreaker,
      signingSecret: TEST_SECRET,
    });

    const first = await service.createStream(
      {
        teamId: "team_a",
        idempotencyKey: "key_1",
        dataroomId: "dr_1",
      },
      "user_1",
    );
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, CLEANROOM_BROWSER_STREAM_EVENT_TYPE);
    assert.equal(
      first.event.data.featureId,
      CLEANROOM_BROWSER_STREAM_FEATURE_ID,
    );

    const replay = await service.createStream(
      {
        teamId: "team_a",
        idempotencyKey: "key_1",
        dataroomId: "dr_1",
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, first.record.id);

    // Tenant isolation
    const teamBList = await service.listStreams("team_b");
    assert.equal(teamBList.length, 0);

    // Optimistic locking conflict
    await assert.rejects(
      () =>
        service.updateStream(
          {
            teamId: "team_a",
            id: first.record.id,
            expectedVersion: 99,
            status: "TERMINATED",
          },
          "user_1",
        ),
      (err: unknown) =>
        err instanceof Error &&
        "httpStatus" in err &&
        (err as { httpStatus: number }).httpStatus === 409,
    );

    // Rate limit 429
    const tightService = new CleanroomBrowserStreamService({
      repository: repo,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0),
      signingSecret: TEST_SECRET,
    });
    await tightService.listStreams("team_rl");
    await assert.rejects(
      () => tightService.listStreams("team_rl"),
      (err: unknown) =>
        err instanceof Error &&
        "httpStatus" in err &&
        (err as { httpStatus: number }).httpStatus === 429,
    );

    // Circuit breaker opens after 5 failures
    const failingRepo: CleanroomBrowserStreamRepository = {
      async findByTeam() {
        throw new Error("db down");
      },
      async findById() {
        throw new Error("db down");
      },
      async findByTeamAndIdempotencyKey() {
        throw new Error("db down");
      },
      async create() {
        throw new Error("db down");
      },
      async updateWithOptimisticLock() {
        throw new Error("db down");
      },
      async deleteById() {
        throw new Error("db down");
      },
    };
    const cbService = new CleanroomBrowserStreamService({
      repository: failingRepo,
      rateLimiter: new TenantTokenBucketRateLimiter(20, 1),
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      signingSecret: TEST_SECRET,
    });
    for (let i = 0; i < 5; i++) {
      await assert.rejects(() => cbService.listStreams("team_cb"));
    }
    await assert.rejects(
      () => cbService.listStreams("team_cb"),
      (err: unknown) =>
        err instanceof Error &&
        "httpStatus" in err &&
        (err as { httpStatus: number }).httpStatus === 503,
    );
  });

  it("handles HTTP routes with 200/201/400/401/403/409 and Cache-Control: no-store", async () => {
    const repo = new InMemoryCleanroomStreamRepository();
    const service = new CleanroomBrowserStreamService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const baseUrl =
      "http://localhost/api/v2/docusend_papermaker/cleanroom-browser-stream";

    // 400 validation error
    const badRes = await handleGetCleanroomStreams(new Request(baseUrl), {
      service,
      authDeps: makeAuthDeps(),
    });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthRes = await handleGetCleanroomStreams(
      new Request(`${baseUrl}?teamId=team_a`),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofRes = await handleGetCleanroomStreams(
      new Request(`${baseUrl}?teamId=team_a`, {
        headers: { "x-tenant-id": "team_evil" },
      }),
      {
        service,
        authDeps: makeAuthDeps(),
      },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 201 create
    const createRes = await handleCreateCleanroomStream(
      new Request(baseUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          idempotencyKey: "http_idem_1",
          dataroomId: "dr_http",
          codec: "AV1",
          frameLatencyMs: 38,
          zeroClientCache: true,
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      stream: { id: string; version: number };
    };

    // 200 list
    const listRes = await handleGetCleanroomStreams(
      new Request(`${baseUrl}?teamId=team_a`),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    // 409 conflict on update
    const conflictRes = await handleUpdateCleanroomStream(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          id: createdBody.stream.id,
          expectedVersion: 5,
          status: "TERMINATED",
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 delete
    const deleteRes = await handleDeleteCleanroomStream(
      new Request(`${baseUrl}?teamId=team_a&id=${createdBody.stream.id}`, {
        method: "DELETE",
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
