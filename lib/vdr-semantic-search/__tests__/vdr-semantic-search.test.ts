import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/vdr-semantic-search/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  VDR_SEMANTIC_SEARCH_EVENT_TYPE,
  VdrSemanticSearchError,
  VdrSemanticSearchService,
  buildPdfJsDeepLink,
  computeVdrSearchAuditChecksum,
  evaluateSearchSla,
  resolveVdrSearchSigningSecret,
  verifyVdrSearchAuditChecksum,
  type CreateVdrSemanticSearchRepoData,
  type MatchedBbox,
  type UpdateVdrSemanticSearchRepoData,
  type VdrSearchStatus,
  type VdrSemanticSearchRecord,
  type VdrSemanticSearchRepository,
} from "@/lib/vdr-semantic-search";

const TEST_SECRET = "test-signing-secret-r35-f46-0123456789";

const BASE_BBOX: MatchedBbox = {
  documentId: "doc_indemnity_01",
  folderId: "folder_legal_01",
  page: 4,
  x0: 0.12,
  y0: 0.25,
  x1: 0.88,
  y1: 0.37,
  citationText: "Indemnification cap equals 2x annual fees.",
  score: 0.94,
};

class InMemoryVdrSearchRepository implements VdrSemanticSearchRepository {
  public readonly records = new Map<string, VdrSemanticSearchRecord>();
  public readonly calls: string[] = [];
  public failNextWith: Error | null = null;
  private seq = 1;

  private maybeThrow() {
    if (this.failNextWith) {
      const err = this.failNextWith;
      this.failNextWith = null;
      throw err;
    }
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<VdrSemanticSearchRecord | null> {
    this.calls.push(`findById:${teamId}:${id}`);
    this.maybeThrow();
    const row = this.records.get(id);
    if (!row || row.teamId !== teamId) return null;
    return { ...row };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<VdrSemanticSearchRecord | null> {
    this.calls.push(`findByIdempotencyKey:${teamId}:${idempotencyKey}`);
    this.maybeThrow();
    for (const row of this.records.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return { ...row };
      }
    }
    return null;
  }

  async listByTeam(params: {
    teamId: string;
    dataroomId?: string;
    status?: VdrSearchStatus;
    limit?: number;
  }): Promise<VdrSemanticSearchRecord[]> {
    this.calls.push(`listByTeam:${params.teamId}`);
    this.maybeThrow();
    const rows = [...this.records.values()].filter((row) => {
      if (row.teamId !== params.teamId) return false;
      if (params.dataroomId && row.dataroomId !== params.dataroomId) {
        return false;
      }
      if (params.status && row.status !== params.status) return false;
      return true;
    });
    return rows.slice(0, params.limit ?? 50).map((r) => ({ ...r }));
  }

  async create(
    data: CreateVdrSemanticSearchRepoData,
  ): Promise<VdrSemanticSearchRecord> {
    this.calls.push(`create:${data.teamId}:${data.idempotencyKey}`);
    this.maybeThrow();
    const now = new Date();
    const record: VdrSemanticSearchRecord = {
      id: `vdr_idx_${this.seq++}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      dataroomId: data.dataroomId,
      queryText: data.queryText,
      matchedBboxJson: { ...data.matchedBboxJson },
      searchLatencyMs: data.searchLatencyMs,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record };
  }

  async updateWithOptimisticLock(
    data: UpdateVdrSemanticSearchRepoData,
  ): Promise<VdrSemanticSearchRecord | null> {
    this.calls.push(
      `updateWithOptimisticLock:${data.teamId}:${data.id}:v${data.expectedVersion}`,
    );
    this.maybeThrow();
    const existing = this.records.get(data.id);
    if (
      !existing ||
      existing.teamId !== data.teamId ||
      existing.version !== data.expectedVersion
    ) {
      return null;
    }
    const updated: VdrSemanticSearchRecord = {
      ...existing,
      status: data.status,
      searchLatencyMs: data.searchLatencyMs,
      matchedBboxJson: { ...data.matchedBboxJson },
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.records.set(updated.id, updated);
    return { ...updated };
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    this.calls.push(`delete:${teamId}:${id}`);
    this.maybeThrow();
    const existing = this.records.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    this.records.delete(id);
    return true;
  }
}

function makeAuthDeps(overrides?: Partial<AuthDependencies>): AuthDependencies {
  return {
    getSessionUserId: async () => "user_alice",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F46 Semantic VDR Search & Cited Page Deep-Linker", () => {
  it("builds exact PDF.js bbox deep-links and rejects invalid coordinates", () => {
    const link = buildPdfJsDeepLink(BASE_BBOX);
    assert.equal(
      link,
      "/viewer/doc_indemnity_01#page=4&bbox=0.12,0.25,0.88,0.37",
    );

    assert.throws(
      () => buildPdfJsDeepLink({ ...BASE_BBOX, x1: 0.1 }),
      (err: unknown) =>
        err instanceof VdrSemanticSearchError &&
        err.code === "INVALID_BBOX_COORDINATES",
    );
    assert.throws(
      () => buildPdfJsDeepLink({ ...BASE_BBOX, page: 0 }),
      (err: unknown) =>
        err instanceof VdrSemanticSearchError &&
        err.code === "INVALID_BBOX_PAGE",
    );
  });

  it("evaluates <250ms p95 search SLA and degrades slow queries", async () => {
    assert.deepEqual(evaluateSearchSla(110), {
      slaCompliant: true,
      degraded: false,
      thresholdMs: 250,
    });
    assert.deepEqual(evaluateSearchSla(250), {
      slaCompliant: false,
      degraded: true,
      thresholdMs: 250,
    });

    const repo = new InMemoryVdrSearchRepository();
    const service = new VdrSemanticSearchService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const slow = await service.createIndex({
      teamId: "team_a",
      idempotencyKey: "idem-slow-1",
      dataroomId: "dr_1",
      queryText: "indemnity cap",
      matchedBbox: BASE_BBOX,
      allowedFolderIds: ["folder_legal_01"],
      searchLatencyMs: 310,
      createdByUserId: "user_alice",
    });

    assert.equal(slow.record.status, "DEGRADED");
    assert.equal(slow.slaCompliant, false);
    assert.equal(slow.degraded, true);
    assert.equal(slow.event?.type, VDR_SEMANTIC_SEARCH_EVENT_TYPE);
    assert.equal(slow.event?.specversion, "1.0");
  });

  it("computes and verifies HMAC-SHA256 audit checksums with no fallback secret", () => {
    const prev = {
      a: process.env.VDR_SEMANTIC_SEARCH_SIGNING_SECRET,
      b: process.env.DOCUSEND_SIGNING_SECRET,
      c: process.env.NEXTAUTH_SECRET,
    };
    delete process.env.VDR_SEMANTIC_SEARCH_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(() => resolveVdrSearchSigningSecret());
    } finally {
      if (prev.a !== undefined)
        process.env.VDR_SEMANTIC_SEARCH_SIGNING_SECRET = prev.a;
      if (prev.b !== undefined) process.env.DOCUSEND_SIGNING_SECRET = prev.b;
      if (prev.c !== undefined) process.env.NEXTAUTH_SECRET = prev.c;
    }

    const payload = {
      teamId: "team_a",
      idempotencyKey: "idem-crypto-1",
      dataroomId: "dr_1",
      queryText: "change of control",
      matchedBbox: BASE_BBOX,
      searchLatencyMs: 120,
      status: "INDEXED" as const,
      version: 1,
      createdByUserId: "user_alice",
    };

    const checksum = computeVdrSearchAuditChecksum(payload, TEST_SECRET);
    assert.equal(checksum.length, 64);
    assert.equal(
      verifyVdrSearchAuditChecksum(payload, checksum, TEST_SECRET),
      true,
    );
    assert.equal(
      verifyVdrSearchAuditChecksum(
        { ...payload, queryText: "tampered query" },
        checksum,
        TEST_SECRET,
      ),
      false,
    );
  });

  it("enforces folder ACL, idempotency, optimistic lock 409, and tenant isolation", async () => {
    const repo = new InMemoryVdrSearchRepository();
    const service = new VdrSemanticSearchService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    // Denied folder ACL -> 403
    await assert.rejects(
      () =>
        service.createIndex({
          teamId: "team_a",
          idempotencyKey: "idem-acl-deny",
          dataroomId: "dr_1",
          queryText: "board minutes",
          matchedBbox: BASE_BBOX,
          allowedFolderIds: ["folder_other"],
          createdByUserId: "user_alice",
        }),
      (err: unknown) =>
        err instanceof VdrSemanticSearchError &&
        err.httpStatus === 403 &&
        err.code === "FOLDER_ACL_DENIED",
    );

    // Create + idempotent replay
    const first = await service.createIndex({
      teamId: "team_a",
      idempotencyKey: "idem-1",
      dataroomId: "dr_1",
      queryText: "indemnity cap",
      matchedBbox: BASE_BBOX,
      allowedFolderIds: ["folder_legal_01"],
      searchLatencyMs: 95,
      createdByUserId: "user_alice",
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.record.version, 1);

    const replay = await service.createIndex({
      teamId: "team_a",
      idempotencyKey: "idem-1",
      dataroomId: "dr_1",
      queryText: "indemnity cap",
      matchedBbox: BASE_BBOX,
      allowedFolderIds: ["folder_legal_01"],
      searchLatencyMs: 95,
      createdByUserId: "user_alice",
    });
    assert.equal(replay.deduplicated, true);
    assert.equal(replay.record.id, first.record.id);
    assert.equal(replay.event, null);

    // Tenant isolation: team_b cannot read team_a's index
    await assert.rejects(
      () => service.getById("team_b", first.record.id),
      (err: unknown) =>
        err instanceof VdrSemanticSearchError && err.httpStatus === 404,
    );

    // Optimistic locking conflict -> 409
    await assert.rejects(
      () =>
        service.updateStatus({
          id: first.record.id,
          teamId: "team_a",
          expectedVersion: 99,
          status: "STALE",
        }),
      (err: unknown) =>
        err instanceof VdrSemanticSearchError &&
        err.httpStatus === 409 &&
        err.code === "OPTIMISTIC_LOCK_CONFLICT",
    );

    // Valid update increments version to 2
    const updated = await service.updateStatus({
      id: first.record.id,
      teamId: "team_a",
      expectedVersion: 1,
      status: "REINDEXING",
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "REINDEXING");

    assert.ok(repo.calls.some((c) => c.startsWith("create:team_a:idem-1")));
    assert.ok(
      repo.calls.some((c) =>
        c.startsWith(`updateWithOptimisticLock:team_a:${first.record.id}:v1`),
      ),
    );
  });

  it("trips sliding-window circuit breaker (5 fails / 30s) and enforces token-bucket rate limit 429", async () => {
    const repo = new InMemoryVdrSearchRepository();
    const cb = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const rl = new TenantTokenBucketRateLimiter(10, 0.1);
    let now = 1_000_000;

    const service = new VdrSemanticSearchService({
      repository: repo,
      circuitBreaker: cb,
      rateLimiter: rl,
      signingSecret: TEST_SECRET,
      nowMs: () => now,
    });

    for (let i = 0; i < 5; i++) {
      repo.failNextWith = new Error("transient db failure");
      await assert.rejects(() => service.list({ teamId: "team_cb" }));
      now += 1000;
    }

    await assert.rejects(
      () => service.list({ teamId: "team_cb" }),
      (err: unknown) =>
        err instanceof VdrSemanticSearchError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN",
    );

    const limitedService = new VdrSemanticSearchService({
      repository: new InMemoryVdrSearchRepository(),
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.01),
      signingSecret: TEST_SECRET,
      nowMs: () => now,
    });

    await limitedService.list({ teamId: "team_rl" });
    await assert.rejects(
      () => limitedService.list({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof VdrSemanticSearchError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMITED" &&
        (err.retryAfterSec ?? 0) >= 1,
    );
  });

  it("route handlers return 200/201/400/401/403/409 with Cache-Control: no-store", async () => {
    const repo = new InMemoryVdrSearchRepository();
    const service = new VdrSemanticSearchService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const authDeps = makeAuthDeps();

    // 401 unauthenticated
    const res401 = await handleGet(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/vdr-semantic-search?teamId=team_a",
      ),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(res401.status, 401);
    assert.equal(res401.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const res403 = await handleGet(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/vdr-semantic-search?teamId=team_a",
        { headers: { "x-tenant-id": "team_evil" } },
      ),
      { service, authDeps },
    );
    assert.equal(res403.status, 403);
    assert.equal(res403.headers.get("cache-control"), "no-store");

    // 400 validation error
    const res400 = await handlePost(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/vdr-semantic-search",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ teamId: "team_a" }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(res400.status, 400);
    assert.equal(res400.headers.get("cache-control"), "no-store");

    // 201 create
    const res201 = await handlePost(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/vdr-semantic-search",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "http-idem-1",
            dataroomId: "dr_1",
            queryText: "liquidation preference",
            matchedBbox: BASE_BBOX,
            allowedFolderIds: ["folder_legal_01"],
            searchLatencyMs: 85,
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(res201.status, 201);
    assert.equal(res201.headers.get("cache-control"), "no-store");
    const createdBody = (await res201.json()) as {
      ok: boolean;
      data: VdrSemanticSearchRecord;
      pdfJsDeepLink: string;
    };
    assert.equal(createdBody.ok, true);
    assert.equal(
      createdBody.pdfJsDeepLink,
      "/viewer/doc_indemnity_01#page=4&bbox=0.12,0.25,0.88,0.37",
    );

    // 200 list
    const res200 = await handleGet(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/vdr-semantic-search?teamId=team_a",
      ),
      { service, authDeps },
    );
    assert.equal(res200.status, 200);
    assert.equal(res200.headers.get("cache-control"), "no-store");

    // 409 optimistic lock conflict
    const res409 = await handlePatch(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/vdr-semantic-search",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: createdBody.data.id,
            teamId: "team_a",
            expectedVersion: 42,
            status: "STALE",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(res409.status, 409);
    assert.equal(res409.headers.get("cache-control"), "no-store");

    // 200 delete
    const resDelete = await handleDelete(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/vdr-semantic-search?teamId=team_a&id=${createdBody.data.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(resDelete.status, 200);
    assert.equal(resDelete.headers.get("cache-control"), "no-store");
  });
});
