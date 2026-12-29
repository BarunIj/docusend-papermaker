import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { createWebWorkspaceHandlers } from "@/app/api/v2/docusend_papermaker/web-workspace/handlers";
import {
  WEB_WORKSPACE_EVENT_TYPE,
  WEB_WORKSPACE_FEATURE_ID,
  WEB_WORKSPACE_LCP_SLA_MS,
  WebWorkspaceService,
  WebWorkspaceServiceError,
  computeWebWorkspaceAuditChecksum,
  evaluateLcpSla,
  resolveWebWorkspaceSigningSecret,
  verifyWebWorkspaceAuditChecksum,
  type RepositoryCreateData,
  type RepositoryUpdateData,
  type WebWorkspaceRepository,
  type WebWorkspaceSessionRecord,
  type WebWorkspaceStatus,
} from "@/lib/web-workspace";

const TEST_SIGNING_SECRET = "test-signing-secret-r35-f38-minimum-16-chars";

class MockWebWorkspaceRepository implements WebWorkspaceRepository {
  public readonly rows = new Map<string, WebWorkspaceSessionRecord>();
  public readonly calls: string[] = [];
  public nextError: Error | null = null;
  private seq = 1;

  private maybeThrow() {
    if (this.nextError) {
      const err = this.nextError;
      this.nextError = null;
      throw err;
    }
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<WebWorkspaceSessionRecord | null> {
    this.calls.push("findByTeamAndIdempotencyKey");
    this.maybeThrow();
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return row;
      }
    }
    return null;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<WebWorkspaceSessionRecord | null> {
    this.calls.push("findById");
    this.maybeThrow();
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return row;
  }

  async listByTeam(
    teamId: string,
    filters?: { userId?: string; status?: WebWorkspaceStatus },
  ): Promise<WebWorkspaceSessionRecord[]> {
    this.calls.push("listByTeam");
    this.maybeThrow();
    return Array.from(this.rows.values()).filter((row) => {
      if (row.teamId !== teamId) return false;
      if (filters?.userId && row.userId !== filters.userId) return false;
      if (filters?.status && row.status !== filters.status) return false;
      return true;
    });
  }

  async create(data: RepositoryCreateData): Promise<WebWorkspaceSessionRecord> {
    this.calls.push("create");
    this.maybeThrow();
    const now = new Date();
    const record: WebWorkspaceSessionRecord = {
      id: `ws_${this.seq++}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      userId: data.userId,
      prefsJson: data.prefsJson,
      onboardingDone: data.onboardingDone,
      lcpMs: data.lcpMs,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    return record;
  }

  async updateWithVersion(
    data: RepositoryUpdateData,
  ): Promise<WebWorkspaceSessionRecord | null> {
    this.calls.push("updateWithVersion");
    this.maybeThrow();
    const existing = this.rows.get(data.id);
    if (!existing || existing.teamId !== data.teamId) return null;
    if (existing.version !== data.expectedVersion) return null;

    const updated: WebWorkspaceSessionRecord = {
      ...existing,
      prefsJson: data.prefsJson,
      onboardingDone: data.onboardingDone,
      lcpMs: data.lcpMs,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      updatedAt: new Date(),
    };
    this.rows.set(updated.id, updated);
    return updated;
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    this.calls.push("deleteById");
    this.maybeThrow();
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    this.rows.delete(id);
    return true;
  }
}

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): Partial<AuthDependencies> {
  return {
    getSessionUserId: async () => "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_userId, _teamId) => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F38 Standalone Web Application Bootstrap & Workspace Session", () => {
  it("evaluates Core Web Vitals LCP SLA (< 1200ms) and degrades breaching ACTIVE sessions", async () => {
    const repo = new MockWebWorkspaceRepository();
    const service = new WebWorkspaceService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });

    assert.equal(WEB_WORKSPACE_LCP_SLA_MS, 1200);
    assert.deepEqual(evaluateLcpSla(820), {
      lcpMs: 820,
      thresholdMs: 1200,
      withinSla: true,
      rating: "GOOD",
    });
    assert.deepEqual(evaluateLcpSla(1200), {
      lcpMs: 1200,
      thresholdMs: 1200,
      withinSla: false,
      rating: "DEGRADED",
    });

    const created = await service.createSession({
      teamId: "team_a",
      idempotencyKey: "idem-lcp-breach",
      userId: "user_1",
      lcpMs: 1450,
      createdByUserId: "user_1",
    });

    assert.equal(created.session.status, "DEGRADED");
    assert.equal(created.sla.withinSla, false);
    assert.equal(created.event.specversion, "1.0");
    assert.equal(created.event.type, WEB_WORKSPACE_EVENT_TYPE);
    assert.equal(created.event.data.featureId, WEB_WORKSPACE_FEATURE_ID);
    assert.equal(created.event.data.lcpWithinSla, false);
    assert.ok(repo.calls.includes("create"));
  });

  it("computes and verifies HMAC-SHA256 audit checksums and fails closed without secret", () => {
    const payload = {
      teamId: "team_a",
      idempotencyKey: "idem-crypto-1",
      userId: "user_1",
      status: "STANDALONE",
      version: 1,
      onboardingDone: true,
      lcpMs: 750,
      prefsJson: { b: 2, a: 1 },
      payloadJson: { mode: "standalone" },
    };

    const checksum = computeWebWorkspaceAuditChecksum(
      payload,
      TEST_SIGNING_SECRET,
    );
    assert.equal(checksum.length, 64);
    assert.equal(
      verifyWebWorkspaceAuditChecksum(payload, checksum, TEST_SIGNING_SECRET),
      true,
    );
    assert.equal(
      verifyWebWorkspaceAuditChecksum(
        { ...payload, lcpMs: 999 },
        checksum,
        TEST_SIGNING_SECRET,
      ),
      false,
    );

    assert.throws(
      () => resolveWebWorkspaceSigningSecret(["MISSING_R35_F38_TEST_SECRET"]),
      EnvConfigError,
    );
  });

  it("enforces idempotency deduplication, optimistic locking (409), and tenant isolation", async () => {
    const repo = new MockWebWorkspaceRepository();
    const service = new WebWorkspaceService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });

    const first = await service.createSession({
      teamId: "team_a",
      idempotencyKey: "idem-1",
      userId: "user_1",
      status: "STANDALONE",
      createdByUserId: "user_1",
    });
    const replay = await service.createSession({
      teamId: "team_a",
      idempotencyKey: "idem-1",
      userId: "user_1",
      status: "STANDALONE",
      createdByUserId: "user_1",
    });

    assert.equal(first.idempotentReplay, false);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.session.id, first.session.id);

    await assert.rejects(
      () => service.getSession("team_b", first.session.id),
      (err: unknown) =>
        err instanceof WebWorkspaceServiceError && err.httpStatus === 404,
    );

    const updated = await service.updateSession({
      teamId: "team_a",
      id: first.session.id,
      expectedVersion: 1,
      onboardingDone: true,
      updatedByUserId: "user_1",
    });
    assert.equal(updated.session.version, 2);

    await assert.rejects(
      () =>
        service.updateSession({
          teamId: "team_a",
          id: first.session.id,
          expectedVersion: 1,
          status: "ARCHIVED",
          updatedByUserId: "user_1",
        }),
      (err: unknown) =>
        err instanceof WebWorkspaceServiceError && err.httpStatus === 409,
    );
  });

  it("trips sliding-window circuit breaker after 5 failures and enforces token-bucket rate limit (429)", async () => {
    const repo = new MockWebWorkspaceRepository();
    const service = new WebWorkspaceService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(10, 0.1),
    });

    for (let i = 0; i < 5; i++) {
      repo.nextError = new Error("DB failure");
      await assert.rejects(() => service.listSessions("team_cb"));
    }

    await assert.rejects(
      () => service.listSessions("team_cb"),
      (err: unknown) =>
        err instanceof WebWorkspaceServiceError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_BREAKER_OPEN",
    );

    const rateService = new WebWorkspaceService({
      repository: new MockWebWorkspaceRepository(),
      signingSecret: TEST_SIGNING_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0),
    });

    await rateService.listSessions("team_rl");
    await assert.rejects(
      () => rateService.listSessions("team_rl"),
      (err: unknown) =>
        err instanceof WebWorkspaceServiceError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMIT_EXCEEDED",
    );
  });

  it("handles route HTTP status codes 201/200/400/401/403/409 with Cache-Control: no-store", async () => {
    const repo = new MockWebWorkspaceRepository();
    const service = new WebWorkspaceService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });
    const handlers = createWebWorkspaceHandlers({
      service,
      authDeps: makeAuthDeps(),
    });

    // 400 validation error
    const badGet = await handlers.GET(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/web-workspace",
      ),
    );
    assert.equal(badGet.status, 400);
    assert.equal(badGet.headers.get("cache-control"), "no-store");

    // 201 create
    const createRes = await handlers.POST(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/web-workspace",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "route-idem-1",
            status: "STANDALONE",
            lcpMs: 780,
            onboardingDone: true,
          }),
        },
      ),
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      session: WebWorkspaceSessionRecord;
      event: { type: string };
    };
    assert.equal(createdBody.event.type, WEB_WORKSPACE_EVENT_TYPE);

    // 200 idempotent replay
    const replayRes = await handlers.POST(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/web-workspace",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "route-idem-1",
            status: "STANDALONE",
            lcpMs: 780,
            onboardingDone: true,
          }),
        },
      ),
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.headers.get("cache-control"), "no-store");

    // 200 list
    const listRes = await handlers.GET(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/web-workspace?teamId=team_a",
      ),
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    // 409 version conflict
    const conflictRes = await handlers.PATCH(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/web-workspace",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: createdBody.session.id,
            expectedVersion: 99,
            status: "ACTIVE",
          }),
        },
      ),
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofedRes = await handlers.GET(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/web-workspace?teamId=team_a",
        {
          headers: { "x-tenant-id": "team_evil" },
        },
      ),
    );
    assert.equal(spoofedRes.status, 403);
    assert.equal(spoofedRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthHandlers = createWebWorkspaceHandlers({
      service,
      authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
    });
    const unauthRes = await unauthHandlers.GET(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/web-workspace?teamId=team_a",
      ),
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 delete forbidden for MEMBER
    const memberHandlers = createWebWorkspaceHandlers({
      service,
      authDeps: makeAuthDeps({
        findUserTeamMembership: async () => ({
          role: "MEMBER",
          status: "ACTIVE",
          blockedAt: null,
        }),
      }),
    });
    const memberDeleteRes = await memberHandlers.DELETE(
      new Request(
        `https://example.com/api/v2/docusend_papermaker/web-workspace?teamId=team_a&id=${createdBody.session.id}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(memberDeleteRes.status, 403);
    assert.equal(memberDeleteRes.headers.get("cache-control"), "no-store");

    // 200 delete allowed for ADMIN
    const deleteRes = await handlers.DELETE(
      new Request(
        `https://example.com/api/v2/docusend_papermaker/web-workspace?teamId=team_a&id=${createdBody.session.id}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
