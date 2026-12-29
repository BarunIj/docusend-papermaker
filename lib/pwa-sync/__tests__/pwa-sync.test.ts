import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  LIGHTHOUSE_PWA_SLA_MIN,
  PWA_SYNC_EVENT_TYPE,
  PwaSyncError,
  PwaSyncService,
  computeCursorAuditChecksum,
  evaluatePwaSyncHealth,
  resolvePwaSyncSigningSecret,
  verifyCursorAuditChecksum,
  type CreateCursorPersistenceInput,
  type ListMobileSyncCursorsFilter,
  type MobileSyncCursorRecord,
  type PwaSyncRepository,
  type UpdateCursorPersistenceInput,
} from "../index";
import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "../../../app/api/v2/docusend_papermaker/pwa-sync/handlers";

const TEST_SECRET = "test-signing-secret-r35-f34-0123456789";

class InMemoryPwaSyncRepository implements PwaSyncRepository {
  public readonly rows = new Map<string, MobileSyncCursorRecord>();
  private seq = 1;
  public calls: string[] = [];

  async findById(id: string): Promise<MobileSyncCursorRecord | null> {
    this.calls.push(`findById:${id}`);
    return this.rows.get(id) ?? null;
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<MobileSyncCursorRecord | null> {
    this.calls.push(`findByTeamAndIdempotencyKey:${teamId}:${idempotencyKey}`);
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return row;
      }
    }
    return null;
  }

  async listByTeam(
    filter: ListMobileSyncCursorsFilter,
  ): Promise<MobileSyncCursorRecord[]> {
    this.calls.push(`listByTeam:${filter.teamId}`);
    return Array.from(this.rows.values())
      .filter((row) => row.teamId === filter.teamId)
      .filter((row) =>
        filter.deviceId ? row.deviceId === filter.deviceId : true,
      )
      .filter((row) => (filter.status ? row.status === filter.status : true))
      .slice(0, filter.limit);
  }

  async create(
    input: CreateCursorPersistenceInput,
  ): Promise<MobileSyncCursorRecord> {
    this.calls.push(`create:${input.teamId}:${input.idempotencyKey}`);
    const now = new Date();
    const record: MobileSyncCursorRecord = {
      id: `cur_${this.seq++}`,
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      deviceId: input.deviceId,
      cursorToken: input.cursorToken,
      pendingMutations: input.pendingMutations,
      pushSubscribed: input.pushSubscribed,
      lighthouseScore: input.lighthouseScore,
      status: input.status,
      version: input.version,
      auditChecksum: input.auditChecksum,
      payloadJson: input.payloadJson,
      createdByUserId: input.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    return record;
  }

  async updateWithOptimisticLock(
    input: UpdateCursorPersistenceInput,
  ): Promise<MobileSyncCursorRecord | null> {
    this.calls.push(
      `updateWithOptimisticLock:${input.id}:v${input.expectedVersion}`,
    );
    const existing = this.rows.get(input.id);
    if (
      !existing ||
      existing.teamId !== input.teamId ||
      existing.version !== input.expectedVersion
    ) {
      return null;
    }
    const updated: MobileSyncCursorRecord = {
      ...existing,
      cursorToken: input.cursorToken,
      pendingMutations: input.pendingMutations,
      pushSubscribed: input.pushSubscribed,
      lighthouseScore: input.lighthouseScore,
      status: input.status,
      version: input.nextVersion,
      auditChecksum: input.auditChecksum,
      payloadJson: input.payloadJson,
      updatedAt: new Date(),
    };
    this.rows.set(updated.id, updated);
    return updated;
  }

  async deleteByIdAndTeam(id: string, teamId: string): Promise<boolean> {
    this.calls.push(`deleteByIdAndTeam:${id}:${teamId}`);
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) {
      return false;
    }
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

describe("R35-F34 Offline-First PWA Sync & Push Alerts", () => {
  it("evaluates Lighthouse PWA >=95 SLA and offline queue reconciliation", () => {
    const synced = evaluatePwaSyncHealth({
      pendingMutations: 0,
      lighthouseScore: 98,
    });
    assert.equal(synced.slaCompliant, true);
    assert.equal(synced.slaMin, LIGHTHOUSE_PWA_SLA_MIN);
    assert.equal(synced.reconciledStatus, "SYNCED");
    assert.equal(synced.degradedReason, null);

    const queued = evaluatePwaSyncHealth({
      requestedStatus: "SYNCED",
      pendingMutations: 4,
      lighthouseScore: 95,
    });
    assert.equal(queued.slaCompliant, true);
    assert.equal(queued.reconciledStatus, "QUEUED");

    const degraded = evaluatePwaSyncHealth({
      requestedStatus: "SYNCED",
      pendingMutations: 0,
      lighthouseScore: 91,
    });
    assert.equal(degraded.slaCompliant, false);
    assert.equal(degraded.reconciledStatus, "DEGRADED");
    assert.ok(degraded.degradedReason);
  });

  it("computes and verifies HMAC-SHA256 audit checksum without fallback secret", () => {
    const payload = {
      teamId: "team_a",
      idempotencyKey: "idem_1",
      deviceId: "ios-pwa-1",
      cursorToken: "tok_1",
      pendingMutations: 2,
      pushSubscribed: true,
      lighthouseScore: 97,
      status: "QUEUED" as const,
      version: 1,
      payloadJson: { b: 2, a: 1 },
    };
    const checksum = computeCursorAuditChecksum(payload, TEST_SECRET);
    assert.equal(checksum.length, 64);
    assert.equal(
      verifyCursorAuditChecksum(payload, checksum, TEST_SECRET),
      true,
    );
    assert.equal(
      verifyCursorAuditChecksum(
        { ...payload, payloadJson: { a: 1, b: 2 } },
        checksum,
        TEST_SECRET,
      ),
      true,
    );
    assert.equal(
      verifyCursorAuditChecksum(
        { ...payload, cursorToken: "tampered" },
        checksum,
        TEST_SECRET,
      ),
      false,
    );

    const prevPwa = process.env.PWA_SYNC_SIGNING_SECRET;
    const prevDoc = process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.PWA_SYNC_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    try {
      assert.throws(() => resolvePwaSyncSigningSecret(), EnvConfigError);
    } finally {
      if (prevPwa !== undefined) process.env.PWA_SYNC_SIGNING_SECRET = prevPwa;
      if (prevDoc !== undefined) process.env.DOCUSEND_SIGNING_SECRET = prevDoc;
    }
  });

  it("enforces idempotency, optimistic locking (409), tenant isolation (403), rate limiting (429), and circuit breaker (503)", async () => {
    const repo = new InMemoryPwaSyncRepository();
    const rateLimiter = new TenantTokenBucketRateLimiter(10, 0);
    const circuitBreaker = new TenantSlidingWindowCircuitBreaker(
      5,
      30_000,
      15_000,
    );
    let nowMs = 1_000_000;

    const service = new PwaSyncService({
      repository: repo,
      rateLimiter,
      circuitBreaker,
      now: () => nowMs,
      signingSecretResolver: () => TEST_SECRET,
    });

    const first = await service.createCursor(
      {
        teamId: "team_a",
        idempotencyKey: "idem_100",
        deviceId: "dev_1",
        cursorToken: "tok_a",
        pendingMutations: 0,
        pushSubscribed: true,
        lighthouseScore: 98,
        payloadJson: { platform: "android" },
      },
      "user_1",
    );
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, PWA_SYNC_EVENT_TYPE);
    assert.ok(repo.calls.includes("create:team_a:idem_100"));

    const replay = await service.createCursor(
      {
        teamId: "team_a",
        idempotencyKey: "idem_100",
        deviceId: "dev_1",
        cursorToken: "tok_a",
        pendingMutations: 0,
        pushSubscribed: true,
        lighthouseScore: 98,
        payloadJson: { platform: "android" },
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, first.record.id);

    await assert.rejects(
      () =>
        service.updateCursor(
          {
            id: first.record.id,
            teamId: "team_b",
            expectedVersion: 1,
            status: "CONFLICT",
          },
          "user_2",
        ),
      (err: unknown) => err instanceof PwaSyncError && err.httpStatus === 403,
    );

    await assert.rejects(
      () =>
        service.updateCursor(
          {
            id: first.record.id,
            teamId: "team_a",
            expectedVersion: 99,
            status: "CONFLICT",
          },
          "user_1",
        ),
      (err: unknown) => err instanceof PwaSyncError && err.httpStatus === 409,
    );

    // Exhaust rate limiter on team_rl
    const rlService = new PwaSyncService({
      repository: repo,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0),
      now: () => nowMs,
      signingSecretResolver: () => TEST_SECRET,
    });
    await rlService.listCursors({ teamId: "team_rl", limit: 10 });
    await assert.rejects(
      () => rlService.listCursors({ teamId: "team_rl", limit: 10 }),
      (err: unknown) => err instanceof PwaSyncError && err.httpStatus === 429,
    );

    // Circuit breaker opens after 5 failures within 30s window
    const failingRepo: PwaSyncRepository = {
      ...repo,
      async listByTeam() {
        throw new Error("DB unavailable");
      },
    };
    const cbService = new PwaSyncService({
      repository: failingRepo,
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      now: () => nowMs,
      signingSecretResolver: () => TEST_SECRET,
    });
    for (let i = 0; i < 5; i++) {
      nowMs += 1000;
      await assert.rejects(() =>
        cbService.listCursors({ teamId: "team_cb", limit: 10 }),
      );
    }
    await assert.rejects(
      () => cbService.listCursors({ teamId: "team_cb", limit: 10 }),
      (err: unknown) => err instanceof PwaSyncError && err.httpStatus === 503,
    );
  });

  it("handles route handlers 200/201/400/401/403/409 with Cache-Control: no-store", async () => {
    const repo = new InMemoryPwaSyncRepository();
    const service = new PwaSyncService({
      repository: repo,
      signingSecretResolver: () => TEST_SECRET,
    });
    const authDeps = makeAuthDeps();

    // 400 validation error
    const badReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pwa-sync?teamId=",
    );
    const badRes = await handleGet(badReq, { service, authDeps });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pwa-sync?teamId=team_a",
    );
    const unauthRes = await handleGet(unauthReq, {
      service,
      authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofable header rejected
    const spoofReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pwa-sync?teamId=team_a",
      { headers: { "x-tenant-id": "team_a" } },
    );
    const spoofRes = await handleGet(spoofReq, { service, authDeps });
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 201 create
    const postReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pwa-sync",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          idempotencyKey: "http_idem_1",
          deviceId: "ipad-pwa-1",
          cursorToken: "cur_http_1",
          pendingMutations: 1,
          pushSubscribed: true,
          lighthouseScore: 96,
          payloadJson: { viewport: "tablet" },
        }),
      },
    );
    const postRes = await handlePost(postReq, { service, authDeps });
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const postBody = (await postRes.json()) as { data: MobileSyncCursorRecord };
    assert.equal(postBody.data.status, "QUEUED");

    // 200 list
    const getReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pwa-sync?teamId=team_a",
    );
    const getRes = await handleGet(getReq, { service, authDeps });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");

    // 409 optimistic lock conflict on PATCH
    const conflictReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pwa-sync",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: postBody.data.id,
          teamId: "team_a",
          expectedVersion: 5,
          status: "SYNCED",
        }),
      },
    );
    const conflictRes = await handlePatch(conflictReq, { service, authDeps });
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 update
    const patchReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/pwa-sync",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: postBody.data.id,
          teamId: "team_a",
          expectedVersion: 1,
          pendingMutations: 0,
          status: "SYNCED",
        }),
      },
    );
    const patchRes = await handlePatch(patchReq, { service, authDeps });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 200 delete
    const deleteReq = new Request(
      `https://example.com/api/v2/docusend_papermaker/pwa-sync?id=${postBody.data.id}&teamId=team_a`,
      { method: "DELETE" },
    );
    const deleteRes = await handleDelete(deleteReq, { service, authDeps });
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
