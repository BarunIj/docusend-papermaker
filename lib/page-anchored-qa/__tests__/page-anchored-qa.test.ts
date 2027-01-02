import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  AuthDependencies,
  AuthenticatedTeamContext,
} from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import { createPageAnchoredQaHandlers } from "../../../app/api/v2/docusend_papermaker/page-anchored-qa/handlers";
import {
  type CreateQaThreadRepoData,
  type ListQaThreadsQuery,
  PAGE_ANCHORED_QA_EVENT_TYPE,
  PageAnchoredQaError,
  type PageAnchoredQaRepository,
  PageAnchoredQaService,
  type QaThreadRecord,
  type UpdateQaThreadRepoData,
  getQaSigningSecret,
  resolvePageAnchor,
  signQaThreadChecksum,
  verifyQaThreadChecksum,
} from "../index";

const TEST_SECRET = "test-signing-secret-f63-at-least-32-chars!!";

class InMemoryQaRepository implements PageAnchoredQaRepository {
  public readonly rows = new Map<string, QaThreadRecord>();
  public createCalls = 0;
  public updateCalls = 0;
  public deleteCalls = 0;
  public listCalls = 0;
  public shouldFail = false;
  private seq = 1;

  async findById(teamId: string, id: string): Promise<QaThreadRecord | null> {
    if (this.shouldFail) throw new Error("Simulated DB failure");
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return row;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<QaThreadRecord | null> {
    if (this.shouldFail) throw new Error("Simulated DB failure");
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return row;
      }
    }
    return null;
  }

  async list(query: ListQaThreadsQuery): Promise<QaThreadRecord[]> {
    if (this.shouldFail) throw new Error("Simulated DB failure");
    this.listCalls += 1;
    return Array.from(this.rows.values())
      .filter((r) => r.teamId === query.teamId)
      .filter((r) => !query.documentId || r.documentId === query.documentId)
      .filter(
        (r) => !query.bidderGroupId || r.bidderGroupId === query.bidderGroupId,
      )
      .filter(
        (r) =>
          query.pageNumber === undefined || r.pageNumber === query.pageNumber,
      )
      .filter((r) => !query.status || r.status === query.status)
      .slice(0, query.limit ?? 50);
  }

  async create(data: CreateQaThreadRepoData): Promise<QaThreadRecord> {
    if (this.shouldFail) throw new Error("Simulated DB failure");
    this.createCalls += 1;
    const now = new Date();
    const row: QaThreadRecord = {
      id: `qa_${this.seq++}`,
      ...data,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(row.id, row);
    return row;
  }

  async updateOptimistic(
    data: UpdateQaThreadRepoData,
  ): Promise<QaThreadRecord | null> {
    if (this.shouldFail) throw new Error("Simulated DB failure");
    this.updateCalls += 1;
    const existing = this.rows.get(data.id);
    if (
      !existing ||
      existing.teamId !== data.teamId ||
      existing.version !== data.expectedVersion
    ) {
      return null;
    }
    const updated: QaThreadRecord = {
      ...existing,
      status: data.status,
      questionText: data.questionText,
      anchorJson: data.anchorJson,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.rows.set(updated.id, updated);
    return updated;
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    if (this.shouldFail) throw new Error("Simulated DB failure");
    this.deleteCalls += 1;
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    return this.rows.delete(id);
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

function makeAuthContext(
  overrides: Partial<AuthenticatedTeamContext> = {},
): AuthenticatedTeamContext {
  return {
    userId: "user_1",
    teamId: "team_a",
    role: "ADMIN",
    authMethod: "session",
    ...overrides,
  };
}

describe("R35-F63 Page-Anchored Q&A & Bidder-Isolated Threads", () => {
  it("resolves coordinate-pinned anchor and falls back to text-quote anchor", () => {
    const coord = resolvePageAnchor(
      { coordinates: { x: 10, y: 20, width: 100, height: 30 } },
      "Sample clause text",
    );
    assert.equal(coord.resolutionMode, "COORDINATE");
    assert.equal(coord.fallbackUsed, false);

    const fallback = resolvePageAnchor(
      { textQuote: { exact: "indemnity cap" } },
      "Section 4 defines the indemnity cap at $1M.",
    );
    assert.equal(fallback.resolutionMode, "TEXT_QUOTE_FALLBACK");
    assert.equal(fallback.fallbackUsed, true);
    assert.equal(fallback.matchedOffset, 22);

    const degraded = resolvePageAnchor(
      { textQuote: { exact: "missing phrase" } },
      "Unrelated page content.",
    );
    assert.equal(degraded.resolutionMode, "DEGRADED");
    assert.equal(degraded.fallbackUsed, true);
  });

  it("signs and verifies HMAC-SHA256 audit checksums and fails without secret", () => {
    const input = {
      teamId: "team_a",
      idempotencyKey: "idem-1",
      documentId: "doc_1",
      bidderGroupId: "bidder_alpha",
      pageNumber: 3,
      anchorJson: { resolutionMode: "COORDINATE" },
      questionText: "Clarify Section 3.2?",
      status: "OPEN",
      version: 1,
      createdByUserId: "user_1",
    };

    const sig = signQaThreadChecksum(input, TEST_SECRET);
    assert.equal(sig.length, 64);
    assert.equal(verifyQaThreadChecksum(input, sig, TEST_SECRET), true);
    assert.equal(
      verifyQaThreadChecksum(
        { ...input, questionText: "Tampered?" },
        sig,
        TEST_SECRET,
      ),
      false,
    );

    const prev = process.env.DOCUSEND_F63_SIGNING_SECRET;
    const prevAudit = process.env.DOCUSEND_AUDIT_SIGNING_SECRET;
    const prevGeneric = process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.DOCUSEND_F63_SIGNING_SECRET;
    delete process.env.DOCUSEND_AUDIT_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    try {
      assert.throws(() => getQaSigningSecret(), EnvConfigError);
    } finally {
      if (prev !== undefined) process.env.DOCUSEND_F63_SIGNING_SECRET = prev;
      if (prevAudit !== undefined)
        process.env.DOCUSEND_AUDIT_SIGNING_SECRET = prevAudit;
      if (prevGeneric !== undefined)
        process.env.DOCUSEND_SIGNING_SECRET = prevGeneric;
    }
  });

  it("enforces strict bidderGroupId isolation, tenant isolation, idempotency, and optimistic locking", async () => {
    const repo = new InMemoryQaRepository();
    const service = new PageAnchoredQaService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const alphaAuth = makeAuthContext({ role: "MEMBER" });
    const created = await service.createThread(alphaAuth, {
      teamId: "team_a",
      idempotencyKey: "idem-alpha-1",
      documentId: "doc_1",
      bidderGroupId: "bidder_alpha",
      pageNumber: 2,
      anchor: { textQuote: { exact: "warranty period" } },
      questionText: "Is the warranty period 12 or 24 months?",
      pageText: "The standard warranty period begins at delivery.",
    });

    assert.equal(created.idempotentReplay, false);
    assert.equal(created.event.type, PAGE_ANCHORED_QA_EVENT_TYPE);
    assert.equal(repo.createCalls, 1);

    // Idempotent replay returns existing thread without creating a duplicate
    const replayed = await service.createThread(alphaAuth, {
      teamId: "team_a",
      idempotencyKey: "idem-alpha-1",
      documentId: "doc_1",
      bidderGroupId: "bidder_alpha",
      pageNumber: 2,
      anchor: { textQuote: { exact: "warranty period" } },
      questionText: "Is the warranty period 12 or 24 months?",
    });
    assert.equal(replayed.idempotentReplay, true);
    assert.equal(replayed.thread.id, created.thread.id);
    assert.equal(repo.createCalls, 1);

    // Cross-bidder access via idempotencyKey is denied
    await assert.rejects(
      () =>
        service.createThread(alphaAuth, {
          teamId: "team_a",
          idempotencyKey: "idem-alpha-1",
          documentId: "doc_1",
          bidderGroupId: "bidder_beta",
          pageNumber: 2,
          anchor: { textQuote: { exact: "warranty period" } },
          questionText: "Hijack?",
        }),
      (err: unknown) =>
        err instanceof PageAnchoredQaError && err.httpStatus === 403,
    );

    // Listing for bidder_beta returns zero threads from bidder_alpha
    const betaList = await service.listThreads(alphaAuth, {
      teamId: "team_a",
      bidderGroupId: "bidder_beta",
    });
    assert.equal(betaList.length, 0);

    // Non-admin listing without bidderGroupId is denied
    await assert.rejects(
      () => service.listThreads(alphaAuth, { teamId: "team_a" }),
      (err: unknown) =>
        err instanceof PageAnchoredQaError && err.httpStatus === 403,
    );

    // Tenant isolation violation returns 403
    await assert.rejects(
      () =>
        service.listThreads(makeAuthContext({ teamId: "team_b" }), {
          teamId: "team_a",
          bidderGroupId: "bidder_alpha",
        }),
      (err: unknown) =>
        err instanceof PageAnchoredQaError && err.httpStatus === 403,
    );

    // Cross-bidder update returns 403
    await assert.rejects(
      () =>
        service.updateThread(alphaAuth, {
          teamId: "team_a",
          id: created.thread.id,
          expectedVersion: 1,
          bidderGroupId: "bidder_beta",
          status: "CLOSED",
        }),
      (err: unknown) =>
        err instanceof PageAnchoredQaError && err.httpStatus === 403,
    );

    // Valid update increments version
    const updated = await service.updateThread(alphaAuth, {
      teamId: "team_a",
      id: created.thread.id,
      expectedVersion: 1,
      bidderGroupId: "bidder_alpha",
      status: "ANSWERED",
      answerText: "24 months.",
    });
    assert.equal(updated.thread.version, 2);
    assert.equal(updated.thread.status, "ANSWERED");

    // Stale version update returns 409
    await assert.rejects(
      () =>
        service.updateThread(alphaAuth, {
          teamId: "team_a",
          id: created.thread.id,
          expectedVersion: 1,
          bidderGroupId: "bidder_alpha",
          status: "CLOSED",
        }),
      (err: unknown) =>
        err instanceof PageAnchoredQaError && err.httpStatus === 409,
    );
  });

  it("trips sliding-window circuit breaker (5 fails / 30s) and enforces token-bucket 429", async () => {
    const repo = new InMemoryQaRepository();
    repo.shouldFail = true;
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const service = new PageAnchoredQaService({
      repository: repo,
      circuitBreaker: breaker,
      signingSecret: TEST_SECRET,
      now: () => 1_000_000,
    });
    const auth = makeAuthContext();

    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() =>
        service.listThreads(auth, { teamId: "team_a" }),
      );
    }

    await assert.rejects(
      () => service.listThreads(auth, { teamId: "team_a" }),
      (err: unknown) =>
        err instanceof PageAnchoredQaError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_BREAKER_OPEN",
    );

    const limiter = new TenantTokenBucketRateLimiter(1, 0.01);
    const rateRepo = new InMemoryQaRepository();
    const rateService = new PageAnchoredQaService({
      repository: rateRepo,
      rateLimiter: limiter,
      signingSecret: TEST_SECRET,
      now: () => 2_000_000,
    });

    await rateService.listThreads(auth, { teamId: "team_a" });
    await assert.rejects(
      () => rateService.listThreads(auth, { teamId: "team_a" }),
      (err: unknown) =>
        err instanceof PageAnchoredQaError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMIT_EXCEEDED",
    );
  });

  it("returns 200/201/400/401/403/409 with Cache-Control: no-store across route handlers", async () => {
    const repo = new InMemoryQaRepository();
    const service = new PageAnchoredQaService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const handlers = createPageAnchoredQaHandlers({
      service,
      authDeps: makeAuthDeps(),
    });

    // 400 on invalid query
    const badGet = await handlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/page-anchored-qa",
      ),
    );
    assert.equal(badGet.status, 400);
    assert.equal(badGet.headers.get("cache-control"), "no-store");

    // 401 when unauthenticated
    const unauthHandlers = createPageAnchoredQaHandlers({
      service,
      authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
    });
    const unauthGet = await unauthHandlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/page-anchored-qa?teamId=team_a",
      ),
    );
    assert.equal(unauthGet.status, 401);
    assert.equal(unauthGet.headers.get("cache-control"), "no-store");

    // 403 on spoofed identity header
    const spoofedGet = await handlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/page-anchored-qa?teamId=team_a",
        { headers: { "x-tenant-id": "team_evil" } },
      ),
    );
    assert.equal(spoofedGet.status, 403);
    assert.equal(spoofedGet.headers.get("cache-control"), "no-store");

    // 201 on create
    const createRes = await handlers.POST(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/page-anchored-qa",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "http-idem-1",
            documentId: "doc_http",
            bidderGroupId: "bidder_one",
            pageNumber: 1,
            anchor: { coordinates: { x: 5, y: 10, width: 50, height: 20 } },
            questionText: "Is pricing inclusive of tax?",
          }),
        },
      ),
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      thread: { id: string; version: number };
    };

    // 200 on list
    const listRes = await handlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/page-anchored-qa?teamId=team_a&bidderGroupId=bidder_one",
      ),
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    // 200 on update
    const patchRes = await handlers.PATCH(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/page-anchored-qa",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: createdBody.thread.id,
            expectedVersion: createdBody.thread.version,
            bidderGroupId: "bidder_one",
            status: "ESCALATED",
          }),
        },
      ),
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 409 on stale version update
    const conflictRes = await handlers.PATCH(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/page-anchored-qa",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: createdBody.thread.id,
            expectedVersion: 1,
            bidderGroupId: "bidder_one",
            status: "CLOSED",
          }),
        },
      ),
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 on delete
    const deleteRes = await handlers.DELETE(
      new Request(
        `https://example.test/api/v2/docusend_papermaker/page-anchored-qa?teamId=team_a&id=${createdBody.thread.id}&bidderGroupId=bidder_one`,
        { method: "DELETE" },
      ),
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
