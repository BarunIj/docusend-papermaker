import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDeleteBuyerIntent,
  handleGetBuyerIntent,
  handlePatchBuyerIntent,
  handlePostBuyerIntent,
} from "@/app/api/v2/docusend_papermaker/buyer-intent-detector/handlers";
import {
  dynamic as aliasDynamic,
  DELETE as aliasDelete,
  GET as aliasGet,
  PATCH as aliasPatch,
  POST as aliasPost,
} from "@/app/api/v2/docusend_papermaker/buyer-intent-drop-off-anomaly-detector/route";
import {
  dynamic as routeDynamic,
  DELETE as routeDelete,
  GET as routeGet,
  PATCH as routePatch,
  POST as routePost,
} from "@/app/api/v2/docusend_papermaker/buyer-intent-detector/route";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  BUYER_INTENT_EVENT_TYPE,
  BuyerIntentDetectorService,
  BuyerIntentServiceError,
  computeBuyerIntentAuditChecksum,
  evaluateBuyerIntent,
  resolveBuyerIntentSigningSecret,
  verifyBuyerIntentAuditChecksum,
} from "@/lib/buyer-intent-detector";
import type {
  BuyerIntentDetectorRepository,
  CreateSignalRecordData,
  UpdateSignalRecordData,
} from "@/lib/buyer-intent-detector/repository";
import type {
  BuyerIntentSignalRecord,
  BuyerIntentStatus,
} from "@/lib/buyer-intent-detector/types";

const TEST_SECRET = "test-signing-secret-r35-f43-minimum-length";

function createInMemoryRepository(): BuyerIntentDetectorRepository & {
  records: Map<string, BuyerIntentSignalRecord>;
  calls: string[];
} {
  const records = new Map<string, BuyerIntentSignalRecord>();
  const calls: string[] = [];
  let seq = 0;

  return {
    records,
    calls,
    async findByTeamAndIdempotencyKey(teamId, idempotencyKey) {
      calls.push(`findByTeamAndIdempotencyKey:${teamId}:${idempotencyKey}`);
      for (const rec of records.values()) {
        if (rec.teamId === teamId && rec.idempotencyKey === idempotencyKey) {
          return rec;
        }
      }
      return null;
    },
    async findByIdForTeam(teamId, id) {
      calls.push(`findByIdForTeam:${teamId}:${id}`);
      const rec = records.get(id);
      if (!rec || rec.teamId !== teamId) return null;
      return rec;
    },
    async listByTeam({ teamId, viewerSessionId, status, limit }) {
      calls.push(`listByTeam:${teamId}`);
      return Array.from(records.values())
        .filter((rec) => rec.teamId === teamId)
        .filter(
          (rec) => !viewerSessionId || rec.viewerSessionId === viewerSessionId,
        )
        .filter((rec) => !status || rec.status === status)
        .slice(0, limit);
    },
    async create(data: CreateSignalRecordData) {
      calls.push(`create:${data.teamId}:${data.idempotencyKey}`);
      const now = new Date();
      const record: BuyerIntentSignalRecord = {
        id: `sig_${++seq}`,
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        viewerSessionId: data.viewerSessionId,
        intentScore: data.intentScore,
        normalizedDwellMs: data.normalizedDwellMs,
        botFiltered: data.botFiltered,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
        createdAt: now,
        updatedAt: now,
      };
      records.set(record.id, record);
      return record;
    },
    async updateWithOptimisticLock(data: UpdateSignalRecordData) {
      calls.push(`updateWithOptimisticLock:${data.teamId}:${data.id}`);
      const existing = records.get(data.id);
      if (
        !existing ||
        existing.teamId !== data.teamId ||
        existing.version !== data.expectedVersion
      ) {
        return null;
      }
      const updated: BuyerIntentSignalRecord = {
        ...existing,
        status: data.status,
        version: existing.version + 1,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        updatedAt: new Date(),
      };
      records.set(updated.id, updated);
      return updated;
    },
    async deleteForTeam(teamId, id) {
      calls.push(`deleteForTeam:${teamId}:${id}`);
      const existing = records.get(id);
      if (!existing || existing.teamId !== teamId) return false;
      records.delete(id);
      return true;
    },
  };
}

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): Partial<AuthDependencies> {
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

describe("R35-F43 Buyer Intent & Drop-Off Anomaly Detector", () => {
  it("normalizes dwell by word density and classifies HIGH_CONVICTION vs SKIMMING", () => {
    const high = evaluateBuyerIntent({
      rawDwellMs: 60_000,
      pageWordCount: 225,
      scrollDepthPct: 95,
    });
    assert.equal(high.botFiltered, false);
    assert.equal(high.status, "HIGH_CONVICTION");
    assert.ok(high.intentScore >= 0.65);

    const skim = evaluateBuyerIntent({
      rawDwellMs: 3_000,
      pageWordCount: 600,
      scrollDepthPct: 20,
    });
    assert.equal(skim.botFiltered, false);
    assert.equal(skim.status, "SKIMMING");
    assert.ok(skim.intentScore < 0.65);
  });

  it("suppresses bot inflation for headless browsers, webdriver, bot UA, and rapid page bursts", () => {
    const headless = evaluateBuyerIntent({
      rawDwellMs: 120_000,
      pageWordCount: 100,
      isHeadless: true,
    });
    assert.equal(headless.botFiltered, true);
    assert.equal(headless.intentScore, 0);
    assert.equal(headless.normalizedDwellMs, 0);
    assert.equal(headless.status, "BOT_FILTERED");
    assert.ok(headless.botReasonCodes.includes("HEADLESS_BROWSER"));

    const uaBot = evaluateBuyerIntent({
      rawDwellMs: 90_000,
      pageWordCount: 200,
      userAgent: "Mozilla/5.0 HeadlessChrome/120.0",
    });
    assert.equal(uaBot.botFiltered, true);
    assert.equal(uaBot.intentScore, 0);
    assert.ok(uaBot.botReasonCodes.includes("BOT_USER_AGENT"));

    const burst = evaluateBuyerIntent({
      rawDwellMs: 30_000,
      pageWordCount: 100,
      pagesPerSecond: 6,
    });
    assert.equal(burst.botFiltered, true);
    assert.ok(burst.botReasonCodes.includes("RAPID_PAGE_BURST"));
  });

  it("computes and verifies HMAC-SHA256 checksums without hardcoded fallback secrets", () => {
    const payload = { teamId: "team_a", score: 0.88, nested: { b: 2, a: 1 } };
    const checksum = computeBuyerIntentAuditChecksum(payload, TEST_SECRET);
    assert.equal(checksum.length, 64);
    assert.equal(
      verifyBuyerIntentAuditChecksum(payload, checksum, TEST_SECRET),
      true,
    );
    assert.equal(
      verifyBuyerIntentAuditChecksum(
        { ...payload, score: 0.1 },
        checksum,
        TEST_SECRET,
      ),
      false,
    );

    const prev1 = process.env.BUYER_INTENT_AUDIT_SECRET;
    const prev2 = process.env.DOCUSEND_AUDIT_SIGNING_SECRET;
    const prev3 = process.env.NEXTAUTH_SECRET;
    delete process.env.BUYER_INTENT_AUDIT_SECRET;
    delete process.env.DOCUSEND_AUDIT_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(() => resolveBuyerIntentSigningSecret(), EnvConfigError);
    } finally {
      if (prev1 !== undefined) process.env.BUYER_INTENT_AUDIT_SECRET = prev1;
      if (prev2 !== undefined)
        process.env.DOCUSEND_AUDIT_SIGNING_SECRET = prev2;
      if (prev3 !== undefined) process.env.NEXTAUTH_SECRET = prev3;
    }
  });

  it("enforces idempotency, tenant isolation, optimistic locking (409), rate limiting (429), and circuit breaker (503)", async () => {
    const repo = createInMemoryRepository();
    const limiter = new TenantTokenBucketRateLimiter(10, 0);
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const service = new BuyerIntentDetectorService({
      repository: repo,
      rateLimiter: limiter,
      circuitBreaker: breaker,
      signingSecret: TEST_SECRET,
    });

    const first = await service.createSignal(
      {
        teamId: "team_a",
        idempotencyKey: "idem-1",
        viewerSessionId: "sess-1",
        rawDwellMs: 55_000,
        pageWordCount: 200,
      },
      "user_1",
    );
    assert.equal(first.deduplicated, false);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, BUYER_INTENT_EVENT_TYPE);

    const duplicate = await service.createSignal(
      {
        teamId: "team_a",
        idempotencyKey: "idem-1",
        viewerSessionId: "sess-1",
        rawDwellMs: 55_000,
        pageWordCount: 200,
      },
      "user_1",
    );
    assert.equal(duplicate.deduplicated, true);
    assert.equal(duplicate.signal.id, first.signal.id);

    const teamBList = await service.listSignals({ teamId: "team_b" });
    assert.equal(teamBList.length, 0);

    await assert.rejects(
      () =>
        service.updateSignalStatus({
          teamId: "team_a",
          id: first.signal.id,
          expectedVersion: 99,
          status: "DEGRADED",
        }),
      (err: unknown) =>
        err instanceof BuyerIntentServiceError && err.httpStatus === 409,
    );

    const updated = await service.updateSignalStatus({
      teamId: "team_a",
      id: first.signal.id,
      expectedVersion: 1,
      status: "SKIMMING" as BuyerIntentStatus,
    });
    assert.equal(updated.signal.version, 2);
    assert.equal(updated.signal.status, "SKIMMING");

    const tightLimiter = new TenantTokenBucketRateLimiter(1, 0);
    const rateLimitedService = new BuyerIntentDetectorService({
      repository: repo,
      rateLimiter: tightLimiter,
      signingSecret: TEST_SECRET,
    });
    await rateLimitedService.listSignals({ teamId: "team_rl" });
    await assert.rejects(
      () => rateLimitedService.listSignals({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof BuyerIntentServiceError && err.httpStatus === 429,
    );

    const failingRepo: BuyerIntentDetectorRepository = {
      ...repo,
      async listByTeam() {
        throw new Error("DB unavailable");
      },
    };
    const cb = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const cbService = new BuyerIntentDetectorService({
      repository: failingRepo,
      circuitBreaker: cb,
      signingSecret: TEST_SECRET,
    });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() => cbService.listSignals({ teamId: "team_cb" }));
    }
    await assert.rejects(
      () => cbService.listSignals({ teamId: "team_cb" }),
      (err: unknown) =>
        err instanceof BuyerIntentServiceError && err.httpStatus === 503,
    );
  });

  it("handles route handlers with 200/201/400/401/403/409 and Cache-Control: no-store", async () => {
    const repo = createInMemoryRepository();
    const service = new BuyerIntentDetectorService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    assert.equal(aliasDynamic, routeDynamic);
    assert.equal(aliasGet, routeGet);
    assert.equal(aliasPost, routePost);
    assert.equal(aliasPatch, routePatch);
    assert.equal(aliasDelete, routeDelete);

    const unauthRes = await handleGetBuyerIntent(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/buyer-intent-detector?teamId=team_a",
      ),
      {
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
        service,
      },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    const spoofRes = await handleGetBuyerIntent(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/buyer-intent-detector?teamId=team_a",
        {
          headers: { "x-tenant-id": "evil-tenant" },
        },
      ),
      { authDeps: makeAuthDeps(), service },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    const badReqRes = await handlePostBuyerIntent(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/buyer-intent-detector",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ teamId: "" }),
        },
      ),
      { authDeps: makeAuthDeps(), service },
    );
    assert.equal(badReqRes.status, 400);
    assert.equal(badReqRes.headers.get("cache-control"), "no-store");

    const createRes = await handlePostBuyerIntent(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/buyer-intent-detector",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "route-idem-1",
            viewerSessionId: "route-sess-1",
            rawDwellMs: 60_000,
            pageWordCount: 220,
          }),
        },
      ),
      { authDeps: makeAuthDeps(), service },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      data: { id: string; version: number };
    };
    assert.ok(repo.calls.some((c) => c.startsWith("create:team_a:")));

    const getRes = await handleGetBuyerIntent(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/buyer-intent-detector?teamId=team_a",
      ),
      { authDeps: makeAuthDeps(), service },
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");

    const conflictRes = await handlePatchBuyerIntent(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/buyer-intent-detector",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: createdBody.data.id,
            expectedVersion: 9,
            status: "DEGRADED",
          }),
        },
      ),
      { authDeps: makeAuthDeps(), service },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    const deleteRes = await handleDeleteBuyerIntent(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/buyer-intent-detector?teamId=team_a&id=${createdBody.data.id}`,
        { method: "DELETE" },
      ),
      { authDeps: makeAuthDeps(), service },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
