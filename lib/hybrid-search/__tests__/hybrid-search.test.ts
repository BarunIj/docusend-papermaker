import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  handleDeleteHybridSearch,
  handleGetHybridSearch,
  handlePatchHybridSearch,
  handlePostHybridSearch,
} from "@/app/api/v2/docusend_papermaker/hybrid-search/handlers";
import type {
  AuthDependencies,
  TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  computeCheckpointAuditChecksum,
  HYBRID_SEARCH_CLOUDEVENT_TYPE,
  HybridSearchService,
  InMemoryHybridSearchRepository,
  type PrismaClientWithSearchCheckpoint,
  PrismaHybridSearchRepository,
  type PrismaSearchSyncCheckpointRow,
  verifyCheckpointAuditChecksum,
} from "@/lib/hybrid-search";

const BASE_URL =
  "https://app.docusend.local/api/v2/docusend_papermaker/hybrid-search";

function makeAuthDeps(options?: {
  userId?: string | null;
  role?: TeamMemberRole;
  status?: string;
  blockedAt?: Date | null;
  membershipExists?: boolean;
}): AuthDependencies {
  const userId =
    options && "userId" in options ? (options.userId ?? null) : "user_admin_1";
  const role = options?.role ?? "ADMIN";
  const status = options?.status ?? "ACTIVE";
  const blockedAt = options?.blockedAt ?? null;
  const membershipExists = options?.membershipExists ?? true;

  return {
    async getSessionUserId() {
      return userId;
    },
    async findRestrictedToken() {
      return null;
    },
    async findUserTeamMembership(_uid: string, _teamId: string) {
      if (!membershipExists) return null;
      return { role, status, blockedAt };
    },
  };
}

describe("Feature R35-F14: R24 Hybrid Lexical-Vector Search Adapter", () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv.DOCUSEND_SEARCH_SIGNING_SECRET =
      process.env.DOCUSEND_SEARCH_SIGNING_SECRET;
    savedEnv.DOCUSEND_SIGNING_SECRET = process.env.DOCUSEND_SIGNING_SECRET;
    savedEnv.NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET;
    process.env.DOCUSEND_SEARCH_SIGNING_SECRET =
      "test-hybrid-search-signing-secret-0123456789";
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
  });

  describe("PrismaHybridSearchRepository delegate contract", () => {
    it("invokes Prisma searchSyncCheckpoint delegates for CRUD and optimistic updates", async () => {
      const calls: Array<{ method: string; args: unknown }> = [];
      const now = new Date("2026-12-18T12:00:00.000Z");

      const sampleRow: PrismaSearchSyncCheckpointRow = {
        id: "chk_prisma_1",
        teamId: "team_alpha",
        idempotencyKey: "idem-prisma-001",
        indexName: "docs-main",
        cursorToken: "cursor-0001",
        indexedDocCount: 1,
        status: "SYNCED",
        version: 1,
        auditChecksum: "a".repeat(64),
        payloadJson: {
          documents: [],
          rrfK: 60,
          bm25K1: 1.5,
          bm25B: 0.75,
          quantizationBits: 8,
          lexicalWeight: 0.5,
          vectorWeight: 0.5,
        },
        createdByUserId: "user_admin_1",
        createdAt: now,
        updatedAt: now,
      };

      const mockPrisma: PrismaClientWithSearchCheckpoint = {
        searchSyncCheckpoint: {
          async findFirst(args) {
            calls.push({ method: "findFirst", args });
            return { ...sampleRow, version: 2, cursorToken: "cursor-0002" };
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

      const repo = new PrismaHybridSearchRepository(mockPrisma);

      const created = await repo.create({
        teamId: "team_alpha",
        idempotencyKey: "idem-prisma-001",
        indexName: "docs-main",
        cursorToken: "cursor-0001",
        indexedDocCount: 1,
        status: "SYNCED",
        version: 1,
        auditChecksum: "a".repeat(64),
        payloadJson: sampleRow.payloadJson as never,
        createdByUserId: "user_admin_1",
      });
      assert.equal(created.id, "chk_prisma_1");

      const byIdem = await repo.findByIdempotencyKey(
        "team_alpha",
        "idem-prisma-001",
      );
      assert.equal(byIdem?.idempotencyKey, "idem-prisma-001");

      const listed = await repo.listByTeam("team_alpha", "docs-main");
      assert.equal(listed.length, 1);

      const updated = await repo.updateOptimistic(
        "team_alpha",
        "chk_prisma_1",
        1,
        {
          cursorToken: "cursor-0002",
          indexedDocCount: 1,
          status: "SYNCED",
          version: 2,
          auditChecksum: "b".repeat(64),
          payloadJson: sampleRow.payloadJson as never,
        },
      );
      assert.equal(updated?.version, 2);

      const deleted = await repo.delete("team_alpha", "chk_prisma_1");
      assert.equal(deleted, true);

      assert.deepEqual(
        calls.map((c) => c.method),
        [
          "create",
          "findUnique",
          "findMany",
          "updateMany",
          "findFirst",
          "deleteMany",
        ],
      );
    });
  });

  describe("Positive CRUD, Hybrid RRF Ranking, R22 ACL Pre-Filter, Idempotency, CloudEvents 1.0, and SSE", () => {
    it("supports full CRUD lifecycle, HMAC audit verification, RRF ranking, and R22 ACL pre-filter", async () => {
      const repo = new InMemoryHybridSearchRepository();
      const service = new HybridSearchService({ repository: repo });
      const adminAuth = makeAuthDeps({ userId: "u_admin", role: "ADMIN" });
      const memberAuth = makeAuthDeps({ userId: "u_member", role: "MEMBER" });

      // 1. POST create checkpoint
      const createPayload = {
        teamId: "team_1",
        idempotencyKey: "sync-key-0001",
        indexName: "contracts-v1",
        cursorToken: "cursor-0001",
        status: "SYNCED",
        documents: [
          {
            docId: "doc-hybrid-match",
            title: "Enterprise Indemnity Agreement",
            content:
              "Standard enterprise indemnity clause and liability cap for SaaS contracts.",
            embedding: [0.95, 0.1, 0.05, 0.02],
            aclRoles: ["ADMIN", "MANAGER", "MEMBER"],
          },
          {
            docId: "doc-lexical-only",
            title: "Indemnity Memo",
            content: "Brief indemnity note without vector alignment.",
            embedding: [0.01, 0.02, 0.99, 0.01],
            aclRoles: ["ADMIN", "MANAGER", "MEMBER"],
          },
          {
            docId: "doc-admin-secret",
            title: "Board Indemnity Settlement",
            content:
              "Confidential board-only enterprise indemnity settlement terms.",
            embedding: [0.99, 0.05, 0.01, 0.01],
            aclRoles: ["ADMIN"],
          },
        ],
      };

      const postRes = await handlePostHybridSearch(
        new Request(BASE_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(createPayload),
        }),
        { service, authDeps: adminAuth },
      );

      assert.equal(postRes.status, 201);
      assert.equal(postRes.headers.get("cache-control"), "no-store");
      const createdBody = await postRes.json();
      assert.equal(createdBody.idempotencyReplay, false);
      assert.equal(createdBody.checkpoint.version, 1);
      assert.equal(createdBody.checkpoint.indexedDocCount, 3);
      assert.equal(createdBody.event.specversion, "1.0");
      assert.equal(createdBody.event.type, HYBRID_SEARCH_CLOUDEVENT_TYPE);

      // Verify HMAC-SHA256 checksum via timingSafeEqual
      const checksumValid = verifyCheckpointAuditChecksum(
        {
          teamId: createdBody.checkpoint.teamId,
          idempotencyKey: createdBody.checkpoint.idempotencyKey,
          indexName: createdBody.checkpoint.indexName,
          cursorToken: createdBody.checkpoint.cursorToken,
          indexedDocCount: createdBody.checkpoint.indexedDocCount,
          status: createdBody.checkpoint.status,
          version: createdBody.checkpoint.version,
          payloadJson: createdBody.checkpoint.payloadJson,
        },
        createdBody.checkpoint.auditChecksum,
      );
      assert.equal(checksumValid, true);

      // 2. Idempotency replay
      const replayRes = await handlePostHybridSearch(
        new Request(BASE_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(createPayload),
        }),
        { service, authDeps: adminAuth },
      );
      assert.equal(replayRes.status, 200);
      const replayBody = await replayRes.json();
      assert.equal(replayBody.idempotencyReplay, true);
      assert.equal(replayBody.checkpoint.id, createdBody.checkpoint.id);
      assert.equal(
        replayBody.checkpoint.auditChecksum,
        createdBody.checkpoint.auditChecksum,
      );

      // 3. GET hybrid search as MEMBER -> R22 ACL pre-filter excludes doc-admin-secret
      const memberSearchUrl = `${BASE_URL}?teamId=team_1&indexName=contracts-v1&query=${encodeURIComponent(
        "enterprise indemnity",
      )}&queryEmbedding=${encodeURIComponent("[0.96,0.08,0.04,0.02]")}&topK=5`;
      const memberSearchRes = await handleGetHybridSearch(
        new Request(memberSearchUrl, { method: "GET" }),
        { service, authDeps: memberAuth },
      );
      assert.equal(memberSearchRes.status, 200);
      assert.equal(memberSearchRes.headers.get("cache-control"), "no-store");
      const memberSearchBody = await memberSearchRes.json();
      assert.equal(memberSearchBody.totalCandidates, 3);
      assert.equal(memberSearchBody.aclFilteredCount, 1);
      assert.equal(memberSearchBody.hits.length, 2);
      assert.equal(memberSearchBody.hits[0].docId, "doc-hybrid-match");
      assert.ok(
        memberSearchBody.hits[0].rrfScore > memberSearchBody.hits[1].rrfScore,
      );
      assert.equal(
        memberSearchBody.hits.some(
          (h: { docId: string }) => h.docId === "doc-admin-secret",
        ),
        false,
      );
      assert.equal(memberSearchBody.event.specversion, "1.0");
      assert.equal(memberSearchBody.event.type, HYBRID_SEARCH_CLOUDEVENT_TYPE);

      // 4. GET hybrid search as ADMIN -> sees all 3 docs
      const adminSearchRes = await handleGetHybridSearch(
        new Request(memberSearchUrl, { method: "GET" }),
        { service, authDeps: adminAuth },
      );
      assert.equal(adminSearchRes.status, 200);
      const adminSearchBody = await adminSearchRes.json();
      assert.equal(adminSearchBody.aclFilteredCount, 0);
      assert.equal(adminSearchBody.hits.length, 3);

      // 5. GET SSE stream via Accept: text/event-stream and ?stream=true
      const sseRes = await handleGetHybridSearch(
        new Request(`${memberSearchUrl}&stream=true`, {
          method: "GET",
          headers: { accept: "text/event-stream" },
        }),
        { service, authDeps: memberAuth },
      );
      assert.equal(sseRes.status, 200);
      assert.equal(
        sseRes.headers.get("content-type"),
        "text/event-stream; charset=utf-8",
      );
      assert.equal(sseRes.headers.get("cache-control"), "no-store");
      const sseText = await sseRes.text();
      assert.ok(sseText.includes("event: progress"));
      assert.ok(sseText.includes("acl_prefilter"));
      assert.ok(sseText.includes("rrf_fusion"));
      assert.ok(sseText.includes("event: result"));

      // 6. PATCH optimistic update with monotonic cursor advance
      const patchRes = await handlePatchHybridSearch(
        new Request(BASE_URL, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            id: createdBody.checkpoint.id,
            expectedVersion: 1,
            cursorToken: "cursor-0002",
            status: "SYNCED",
          }),
        }),
        { service, authDeps: adminAuth },
      );
      assert.equal(patchRes.status, 200);
      const patchedBody = await patchRes.json();
      assert.equal(patchedBody.checkpoint.version, 2);
      assert.equal(patchedBody.checkpoint.cursorToken, "cursor-0002");
      assert.equal(patchedBody.event.type, HYBRID_SEARCH_CLOUDEVENT_TYPE);

      // 7. DELETE checkpoint as ADMIN
      const delRes = await handleDeleteHybridSearch(
        new Request(
          `${BASE_URL}?teamId=team_1&id=${createdBody.checkpoint.id}`,
          { method: "DELETE" },
        ),
        { service, authDeps: adminAuth },
      );
      assert.equal(delRes.status, 200);
      const delBody = await delRes.json();
      assert.equal(delBody.deleted, true);
      assert.equal(delBody.event.type, HYBRID_SEARCH_CLOUDEVENT_TYPE);
    });
  });

  describe("Negative security, validation, locking, resilience, and env checks", () => {
    it("returns 400 on Zod validation failure and malformed JSON", async () => {
      const service = new HybridSearchService({
        repository: new InMemoryHybridSearchRepository(),
      });
      const authDeps = makeAuthDeps();

      const badGet = await handleGetHybridSearch(
        new Request(BASE_URL, { method: "GET" }),
        { service, authDeps },
      );
      assert.equal(badGet.status, 400);

      const badPost = await handlePostHybridSearch(
        new Request(BASE_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            idempotencyKey: "ab", // too short
            indexName: "!!!invalid!!!",
            cursorToken: "",
          }),
        }),
        { service, authDeps },
      );
      assert.equal(badPost.status, 400);

      const malformedPost = await handlePostHybridSearch(
        new Request(BASE_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{not-json",
        }),
        { service, authDeps },
      );
      assert.equal(malformedPost.status, 400);
    });

    it("returns 401 when unauthenticated", async () => {
      const service = new HybridSearchService({
        repository: new InMemoryHybridSearchRepository(),
      });
      const unauthDeps = makeAuthDeps({ userId: null });

      const res = await handleGetHybridSearch(
        new Request(`${BASE_URL}?teamId=team_1`, { method: "GET" }),
        { service, authDeps: unauthDeps },
      );
      assert.equal(res.status, 401);
    });

    it("returns 403 on spoofed identity headers and RBAC violations", async () => {
      const service = new HybridSearchService({
        repository: new InMemoryHybridSearchRepository(),
      });
      const adminAuth = makeAuthDeps({ role: "ADMIN" });
      const memberAuth = makeAuthDeps({ role: "MEMBER" });

      // Spoofed x-tenant-id / x-actor-roles
      const spoofedRes = await handleGetHybridSearch(
        new Request(`${BASE_URL}?teamId=team_1`, {
          method: "GET",
          headers: {
            "x-tenant-id": "team_evil",
            "x-actor-roles": "ADMIN",
          },
        }),
        { service, authDeps: adminAuth },
      );
      assert.equal(spoofedRes.status, 403);
      const spoofedJson = await spoofedRes.json();
      assert.equal(spoofedJson.error.code, "SPOOFED_AUTH_HEADER_REJECTED");

      // RBAC: MEMBER cannot DELETE checkpoints
      const rbacRes = await handleDeleteHybridSearch(
        new Request(`${BASE_URL}?teamId=team_1&id=chk_any`, {
          method: "DELETE",
        }),
        { service, authDeps: memberAuth },
      );
      assert.equal(rbacRes.status, 403);
      const rbacJson = await rbacRes.json();
      assert.equal(rbacJson.error.code, "INSUFFICIENT_ROLE");
    });

    it("returns 404 for unknown checkpoints and 409 for version conflict or cursor regression", async () => {
      const service = new HybridSearchService({
        repository: new InMemoryHybridSearchRepository(),
      });
      const adminAuth = makeAuthDeps({ role: "ADMIN" });

      const missingRes = await handleGetHybridSearch(
        new Request(`${BASE_URL}?teamId=team_1&id=chk_missing`, {
          method: "GET",
        }),
        { service, authDeps: adminAuth },
      );
      assert.equal(missingRes.status, 404);

      const postRes = await handlePostHybridSearch(
        new Request(BASE_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            idempotencyKey: "idem-lock-0001",
            indexName: "idx-lock",
            cursorToken: "cursor-0010",
            documents: [],
          }),
        }),
        { service, authDeps: adminAuth },
      );
      assert.equal(postRes.status, 201);
      const created = await postRes.json();

      // Optimistic lock conflict (expectedVersion 99 != 1)
      const versionConflictRes = await handlePatchHybridSearch(
        new Request(BASE_URL, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            id: created.checkpoint.id,
            expectedVersion: 99,
            cursorToken: "cursor-0011",
          }),
        }),
        { service, authDeps: adminAuth },
      );
      assert.equal(versionConflictRes.status, 409);
      const vcJson = await versionConflictRes.json();
      assert.equal(vcJson.error.code, "VERSION_CONFLICT");

      // Monotonic cursor regression (cursor-0005 < cursor-0010)
      const regressionRes = await handlePatchHybridSearch(
        new Request(BASE_URL, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            id: created.checkpoint.id,
            expectedVersion: 1,
            cursorToken: "cursor-0005",
          }),
        }),
        { service, authDeps: adminAuth },
      );
      assert.equal(regressionRes.status, 409);
      const regJson = await regressionRes.json();
      assert.equal(regJson.error.code, "MONOTONIC_CURSOR_REGRESSION");
    });

    it("returns 429 when per-tenant token bucket rate limiter is exhausted", async () => {
      const service = new HybridSearchService({
        repository: new InMemoryHybridSearchRepository(),
        rateLimiter: new TenantTokenBucketRateLimiter(1, 0.01),
      });
      const adminAuth = makeAuthDeps({ role: "ADMIN" });

      const first = await handleGetHybridSearch(
        new Request(`${BASE_URL}?teamId=team_rl`, { method: "GET" }),
        { service, authDeps: adminAuth },
      );
      assert.equal(first.status, 200);

      const second = await handleGetHybridSearch(
        new Request(`${BASE_URL}?teamId=team_rl`, { method: "GET" }),
        { service, authDeps: adminAuth },
      );
      assert.equal(second.status, 429);
      assert.ok(Number(second.headers.get("retry-after")) >= 1);
    });

    it("returns 503 when per-tenant sliding window circuit breaker opens", async () => {
      const failingRepo = new InMemoryHybridSearchRepository();
      failingRepo.listByTeam = async () => {
        throw new Error("Simulated vector store outage");
      };

      const service = new HybridSearchService({
        repository: failingRepo,
        circuitBreaker: new TenantSlidingWindowCircuitBreaker(
          2,
          30_000,
          15_000,
        ),
      });
      const adminAuth = makeAuthDeps({ role: "ADMIN" });

      // Failure 1 -> 500
      const first = await handleGetHybridSearch(
        new Request(`${BASE_URL}?teamId=team_cb`, { method: "GET" }),
        { service, authDeps: adminAuth },
      );
      assert.equal(first.status, 500);

      // Failure 2 trips breaker -> 503
      const second = await handleGetHybridSearch(
        new Request(`${BASE_URL}?teamId=team_cb`, { method: "GET" }),
        { service, authDeps: adminAuth },
      );
      assert.equal(second.status, 503);
      const secondJson = await second.json();
      assert.equal(secondJson.error.code, "CIRCUIT_OPEN");
    });

    it("fails closed with 500 EnvConfigError when signing secret env vars are missing", async () => {
      delete process.env.DOCUSEND_SEARCH_SIGNING_SECRET;
      delete process.env.DOCUSEND_SIGNING_SECRET;
      delete process.env.NEXTAUTH_SECRET;

      assert.throws(() =>
        computeCheckpointAuditChecksum({
          teamId: "team_1",
          idempotencyKey: "idem-env-001",
          indexName: "idx",
          cursorToken: "cursor-1",
          indexedDocCount: 0,
          status: "SYNCED",
          version: 1,
          payloadJson: {},
        }),
      );

      const service = new HybridSearchService({
        repository: new InMemoryHybridSearchRepository(),
      });
      const res = await handlePostHybridSearch(
        new Request(BASE_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            idempotencyKey: "idem-env-001",
            indexName: "idx",
            cursorToken: "cursor-1",
            documents: [],
          }),
        }),
        { service, authDeps: makeAuthDeps({ role: "ADMIN" }) },
      );
      assert.equal(res.status, 500);
      const json = await res.json();
      assert.equal(json.error.code, "ENV_CONFIG_ERROR");
    });
  });
});
