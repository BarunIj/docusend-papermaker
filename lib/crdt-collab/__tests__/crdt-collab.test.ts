import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  CRDT_COLLAB_EVENT_TYPE,
  CrdtCollabError,
  CrdtCollabService,
  FEATURE_ID,
  InMemoryCrdtCollabRepository,
  PrismaCrdtCollabRepository,
  computeCrdtAuditChecksum,
  mergeStateVectors,
  verifyCrdtAuditChecksum,
  type CrdtCollabRepository,
  type PrismaCrdtClientLike,
} from "@/lib/crdt-collab";
import {
  handleDeleteCrdtCollab,
  handleGetCrdtCollab,
  handlePatchCrdtCollab,
  handlePostCrdtCollab,
} from "@/app/api/v2/docusend_papermaker/crdt-collab/handlers";

const TEST_SECRET = "test-crdt-signing-secret-32-bytes-minimum";

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_admin_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (userId: string, teamId: string) => {
      if (userId === "user_admin_1" && teamId === "team_alpha") {
        return { role: "ADMIN", status: "ACTIVE", blockedAt: null };
      }
      if (userId === "user_member_1" && teamId === "team_alpha") {
        return { role: "MEMBER", status: "ACTIVE", blockedAt: null };
      }
      return null;
    },
    ...overrides,
  };
}

describe("R35-F22 CRDT Crypto (HMAC-SHA256)", () => {
  it("computes deterministic HMAC-SHA256 checksums regardless of JSON key order and verifies them", () => {
    const baseInput = {
      teamId: "team_alpha",
      idempotencyKey: "idem_1",
      documentId: "doc_1",
      roomId: "room_1",
      stateVectorHex: "01020304",
      activeEditors: 3,
      propagationMs: 14,
      status: "SYNCED" as const,
      version: 1,
      payloadJson: { b: 2, a: 1, nested: { z: true, m: "ok" } },
    };

    const reorderedInput = {
      ...baseInput,
      stateVectorHex: "01020304".toUpperCase(),
      payloadJson: { nested: { m: "ok", z: true }, a: 1, b: 2 },
    };

    const checksumA = computeCrdtAuditChecksum(baseInput, TEST_SECRET);
    const checksumB = computeCrdtAuditChecksum(reorderedInput, TEST_SECRET);

    assert.equal(checksumA.length, 64);
    assert.match(checksumA, /^[0-9a-f]{64}$/);
    assert.equal(checksumA, checksumB);
    assert.equal(
      verifyCrdtAuditChecksum(baseInput, checksumA, TEST_SECRET),
      true,
    );
    assert.equal(
      verifyCrdtAuditChecksum(
        { ...baseInput, activeEditors: 99 },
        checksumA,
        TEST_SECRET,
      ),
      false,
    );
  });

  it("throws EnvConfigError when no signing secret is configured (zero hardcoded fallback)", () => {
    const prevCrdt = process.env.CRDT_COLLAB_SIGNING_SECRET;
    const prevDocu = process.env.DOCUSEND_SIGNING_SECRET;
    const prevNext = process.env.NEXTAUTH_SECRET;
    delete process.env.CRDT_COLLAB_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    try {
      assert.throws(
        () =>
          computeCrdtAuditChecksum({
            teamId: "team_alpha",
            idempotencyKey: "idem_missing",
            documentId: "doc_1",
            roomId: "room_1",
            stateVectorHex: "0102",
            activeEditors: 1,
            propagationMs: 10,
            status: "SYNCED",
            version: 1,
            payloadJson: {},
          }),
        (err: unknown) =>
          err instanceof EnvConfigError && err.httpStatus === 500,
      );
    } finally {
      if (prevCrdt !== undefined)
        process.env.CRDT_COLLAB_SIGNING_SECRET = prevCrdt;
      if (prevDocu !== undefined)
        process.env.DOCUSEND_SIGNING_SECRET = prevDocu;
      if (prevNext !== undefined) process.env.NEXTAUTH_SECRET = prevNext;
    }
  });
});

describe("R35-F22 CRDT State-Vector Merge", () => {
  it("merges state vectors commutatively, idempotently, and detects divergence", () => {
    const forward = mergeStateVectors(
      "010502",
      "03020209",
      { peerA: 5, peerB: 2 },
      { peerA: 3, peerB: 7, peerC: 1 },
    );
    const reverse = mergeStateVectors(
      "03020209",
      "010502",
      { peerA: 3, peerB: 7, peerC: 1 },
      { peerA: 5, peerB: 2 },
    );

    assert.equal(forward.mergedStateVectorHex, "03050209");
    assert.equal(forward.mergedStateVectorHex, reverse.mergedStateVectorHex);
    assert.deepEqual(forward.mergedClock, { peerA: 5, peerB: 7, peerC: 1 });
    assert.deepEqual(forward.mergedClock, reverse.mergedClock);
    assert.equal(forward.hadDivergence, true);
    assert.equal(forward.byteLength, 4);

    const idempotent = mergeStateVectors("03050209", "03050209");
    assert.equal(idempotent.mergedStateVectorHex, "03050209");
    assert.equal(idempotent.hadDivergence, false);
  });

  it("rejects malformed or odd-length hex vectors with 400", () => {
    assert.throws(
      () => mergeStateVectors("abc", "0102"),
      (err: unknown) =>
        err instanceof CrdtCollabError &&
        err.httpStatus === 400 &&
        err.code === "VALIDATION_ERROR",
    );
  });
});

describe("R35-F22 CrdtCollabService Resilience, Idempotency, Locking & Isolation", () => {
  let repo: InMemoryCrdtCollabRepository;
  let service: CrdtCollabService;

  beforeEach(() => {
    repo = new InMemoryCrdtCollabRepository();
    service = new CrdtCollabService({
      repository: repo,
      signingSecret: TEST_SECRET,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(60, 1),
    });
  });

  it("enforces idempotency deduplication and emits CloudEvents 1.0", async () => {
    const first = await service.createSnapshot({
      teamId: "team_alpha",
      idempotencyKey: "idem_doc1",
      documentId: "doc_1",
      roomId: "room_main",
      stateVectorHex: "010203",
      activeEditors: 2,
      propagationMs: 11,
      createdByUserId: "user_admin_1",
    });

    assert.equal(first.idempotentReplay, false);
    assert.equal(first.data.version, 1);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, CRDT_COLLAB_EVENT_TYPE);
    assert.equal(first.event.data.featureId, FEATURE_ID);

    const replay = await service.createSnapshot({
      teamId: "team_alpha",
      idempotencyKey: "idem_doc1",
      documentId: "doc_1",
      roomId: "room_main",
      stateVectorHex: "010203",
      createdByUserId: "user_admin_1",
    });

    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.data.id, first.data.id);

    await assert.rejects(
      () =>
        service.createSnapshot({
          teamId: "team_alpha",
          idempotencyKey: "idem_doc1",
          documentId: "doc_other",
          roomId: "room_main",
          stateVectorHex: "010203",
          createdByUserId: "user_admin_1",
        }),
      (err: unknown) =>
        err instanceof CrdtCollabError &&
        err.httpStatus === 409 &&
        err.code === "IDEMPOTENCY_CONFLICT",
    );
  });

  it("enforces optimistic locking (409) and strict tenant isolation", async () => {
    const created = await service.createSnapshot({
      teamId: "team_alpha",
      idempotencyKey: "idem_lock",
      documentId: "doc_lock",
      roomId: "room_lock",
      stateVectorHex: "0102",
      createdByUserId: "user_admin_1",
    });

    const merged = await service.mergeSnapshot({
      id: created.data.id,
      teamId: "team_alpha",
      expectedVersion: 1,
      incomingStateVectorHex: "0104",
      activeEditors: 4,
      updatedByUserId: "user_admin_1",
    });
    assert.equal(merged.data.version, 2);
    assert.equal(merged.data.stateVectorHex, "0104");

    // Stale version fails with 409
    await assert.rejects(
      () =>
        service.mergeSnapshot({
          id: created.data.id,
          teamId: "team_alpha",
          expectedVersion: 1,
          incomingStateVectorHex: "0108",
          updatedByUserId: "user_admin_1",
        }),
      (err: unknown) =>
        err instanceof CrdtCollabError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );

    // Cross-tenant access fails cleanly with 404 (no data leakage)
    await assert.rejects(
      () =>
        service.mergeSnapshot({
          id: created.data.id,
          teamId: "team_beta",
          expectedVersion: 2,
          incomingStateVectorHex: "0109",
          updatedByUserId: "user_other",
        }),
      (err: unknown) =>
        err instanceof CrdtCollabError &&
        err.httpStatus === 404 &&
        err.code === "NOT_FOUND",
    );

    const betaList = await service.listSnapshots({ teamId: "team_beta" });
    assert.equal(betaList.items.length, 0);
  });

  it("enforces token-bucket rate limiting with 429", async () => {
    const strictLimiterService = new CrdtCollabService({
      repository: repo,
      signingSecret: TEST_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(2, 0.01),
      now: () => 1_700_000_000_000,
    });

    await strictLimiterService.listSnapshots({ teamId: "team_alpha" });
    await strictLimiterService.listSnapshots({ teamId: "team_alpha" });

    await assert.rejects(
      () => strictLimiterService.listSnapshots({ teamId: "team_alpha" }),
      (err: unknown) =>
        err instanceof CrdtCollabError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMIT_EXCEEDED" &&
        typeof err.retryAfterSec === "number" &&
        err.retryAfterSec >= 1,
    );
  });

  it("opens sliding-window circuit breaker after 5 failures within 30s and returns degraded list / 503 mutation", async () => {
    let clock = 1_700_000_000_000;
    const failingRepo: CrdtCollabRepository = {
      findById: async () => {
        throw new Error("DB down");
      },
      findByIdempotencyKey: async () => {
        throw new Error("DB down");
      },
      list: async () => {
        throw new Error("DB down");
      },
      create: async () => {
        throw new Error("DB down");
      },
      updateWithOptimisticLock: async () => {
        throw new Error("DB down");
      },
      deleteById: async () => {
        throw new Error("DB down");
      },
    };

    const cbService = new CrdtCollabService({
      repository: failingRepo,
      signingSecret: TEST_SECRET,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      now: () => clock,
    });

    for (let i = 0; i < 5; i += 1) {
      clock += 1_000;
      await assert.rejects(
        () => cbService.listSnapshots({ teamId: "team_alpha" }),
        (err: unknown) =>
          err instanceof CrdtCollabError && err.httpStatus === 503,
      );
    }

    // 6th call sees open circuit -> degraded list response
    const degradedList = await cbService.listSnapshots({
      teamId: "team_alpha",
    });
    assert.equal(degradedList.degraded, true);
    assert.deepEqual(degradedList.items, []);
    assert.equal(degradedList.event.data.action, "list_degraded");

    // Mutating call while circuit open throws 503 CIRCUIT_OPEN
    await assert.rejects(
      () =>
        cbService.createSnapshot({
          teamId: "team_alpha",
          idempotencyKey: "idem_cb",
          documentId: "doc_cb",
          roomId: "room_cb",
          stateVectorHex: "0102",
          createdByUserId: "user_admin_1",
        }),
      (err: unknown) =>
        err instanceof CrdtCollabError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN",
    );
  });
});

describe("R35-F22 PrismaCrdtCollabRepository (mock Prisma delegate)", () => {
  it("delegates CRUD and optimistic locking calls to prisma.collabCrdtSnapshot", async () => {
    const calls: string[] = [];
    const now = new Date("2026-12-18T10:00:00.000Z");
    const sampleRow = {
      id: "snap_prisma_1",
      teamId: "team_alpha",
      idempotencyKey: "idem_p1",
      documentId: "doc_p1",
      roomId: "room_p1",
      stateVectorHex: "0102",
      activeEditors: 2,
      propagationMs: 12,
      status: "SYNCED",
      version: 1,
      auditChecksum: "a".repeat(64),
      payloadJson: { peerCount: 2 },
      createdByUserId: "user_admin_1",
      createdAt: now,
      updatedAt: now,
    };

    const mockPrisma: PrismaCrdtClientLike = {
      collabCrdtSnapshot: {
        async create(args) {
          calls.push("create");
          assert.equal(args.data.teamId, "team_alpha");
          return sampleRow;
        },
        async findUnique(args) {
          calls.push("findUnique");
          assert.deepEqual(args.where, {
            teamId_idempotencyKey: {
              teamId: "team_alpha",
              idempotencyKey: "idem_p1",
            },
          });
          return sampleRow;
        },
        async findFirst(args) {
          calls.push("findFirst");
          assert.equal(args.where.teamId, "team_alpha");
          return { ...sampleRow, version: 2 };
        },
        async findMany() {
          calls.push("findMany");
          return [sampleRow];
        },
        async count() {
          calls.push("count");
          return 1;
        },
        async updateMany(args) {
          calls.push("updateMany");
          assert.equal(args.where.version, 1);
          assert.deepEqual(args.data.version, { increment: 1 });
          return { count: 1 };
        },
        async deleteMany(args) {
          calls.push("deleteMany");
          assert.deepEqual(args.where, {
            id: "snap_prisma_1",
            teamId: "team_alpha",
          });
          return { count: 1 };
        },
      },
    };

    const prismaRepo = new PrismaCrdtCollabRepository(mockPrisma);

    const created = await prismaRepo.create({
      teamId: "team_alpha",
      idempotencyKey: "idem_p1",
      documentId: "doc_p1",
      roomId: "room_p1",
      stateVectorHex: "0102",
      activeEditors: 2,
      propagationMs: 12,
      status: "SYNCED",
      version: 1,
      auditChecksum: "a".repeat(64),
      payloadJson: { peerCount: 2 },
      createdByUserId: "user_admin_1",
    });
    assert.equal(created.id, "snap_prisma_1");

    const byKey = await prismaRepo.findByIdempotencyKey(
      "team_alpha",
      "idem_p1",
    );
    assert.equal(byKey?.id, "snap_prisma_1");

    const listed = await prismaRepo.list({ teamId: "team_alpha" });
    assert.equal(listed.total, 1);
    assert.equal(listed.items.length, 1);

    const updated = await prismaRepo.updateWithOptimisticLock({
      id: "snap_prisma_1",
      teamId: "team_alpha",
      expectedVersion: 1,
      data: {
        stateVectorHex: "0104",
        auditChecksum: "b".repeat(64),
      },
    });
    assert.equal(updated?.version, 2);

    const deleted = await prismaRepo.deleteById("team_alpha", "snap_prisma_1");
    assert.equal(deleted, true);

    assert.deepEqual(calls, [
      "create",
      "findUnique",
      "findMany",
      "count",
      "updateMany",
      "findFirst",
      "deleteMany",
    ]);
  });
});

describe("R35-F22 HTTP Route Handlers (200/201/400/401/403/409 + Cache-Control: no-store)", () => {
  let repo: InMemoryCrdtCollabRepository;
  let service: CrdtCollabService;

  beforeEach(() => {
    repo = new InMemoryCrdtCollabRepository();
    service = new CrdtCollabService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
  });

  it("returns 201 on POST create, 200 on replay, 200 on GET/PATCH/DELETE, 409 on lock conflict, all with Cache-Control: no-store", async () => {
    const authDeps = makeAuthDeps();

    // POST 201
    const postReq = new Request(
      "https://example.test/api/v2/docusend_papermaker/crdt-collab",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "http_idem_1",
          documentId: "doc_http",
          roomId: "room_http",
          stateVectorHex: "010203",
          activeEditors: 2,
          propagationMs: 15,
        }),
      },
    );
    const postRes = await handlePostCrdtCollab(postReq, { service, authDeps });
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const postBody = (await postRes.json()) as {
      featureId: string;
      snapshot: { id: string; version: number; stateVectorHex: string };
      idempotentReplay: boolean;
    };
    assert.equal(postBody.featureId, FEATURE_ID);
    assert.equal(postBody.idempotentReplay, false);
    assert.equal(postBody.snapshot.version, 1);

    // POST replay 200
    const replayRes = await handlePostCrdtCollab(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/crdt-collab",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_alpha",
            idempotencyKey: "http_idem_1",
            documentId: "doc_http",
            roomId: "room_http",
            stateVectorHex: "010203",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.headers.get("cache-control"), "no-store");

    // GET 200
    const getRes = await handleGetCrdtCollab(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/crdt-collab?teamId=team_alpha",
      ),
      { service, authDeps },
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");
    const getBody = (await getRes.json()) as {
      items: Array<{ id: string }>;
      total: number;
    };
    assert.equal(getBody.total, 1);
    assert.equal(getBody.items[0].id, postBody.snapshot.id);

    // PATCH 200
    const patchRes = await handlePatchCrdtCollab(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/crdt-collab",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: postBody.snapshot.id,
            teamId: "team_alpha",
            expectedVersion: 1,
            incomingStateVectorHex: "020205",
            activeEditors: 3,
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");
    const patchBody = (await patchRes.json()) as {
      snapshot: { version: number; stateVectorHex: string };
    };
    assert.equal(patchBody.snapshot.version, 2);
    assert.equal(patchBody.snapshot.stateVectorHex, "020205");

    // PATCH 409 stale version
    const conflictRes = await handlePatchCrdtCollab(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/crdt-collab",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: postBody.snapshot.id,
            teamId: "team_alpha",
            expectedVersion: 1,
            incomingStateVectorHex: "090909",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // DELETE 403 for MEMBER role
    const memberDeleteRes = await handleDeleteCrdtCollab(
      new Request(
        `https://example.test/api/v2/docusend_papermaker/crdt-collab?teamId=team_alpha&id=${postBody.snapshot.id}`,
        { method: "DELETE" },
      ),
      {
        service,
        authDeps: makeAuthDeps({
          getSessionUserId: async () => "user_member_1",
        }),
      },
    );
    assert.equal(memberDeleteRes.status, 403);
    assert.equal(memberDeleteRes.headers.get("cache-control"), "no-store");

    // DELETE 200 for ADMIN role
    const deleteRes = await handleDeleteCrdtCollab(
      new Request(
        `https://example.test/api/v2/docusend_papermaker/crdt-collab?teamId=team_alpha&id=${postBody.snapshot.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });

  it("returns 400 on missing teamId, 401 when unauthenticated, and 403 on spoofed headers or non-member", async () => {
    // 400 missing teamId
    const badReqRes = await handleGetCrdtCollab(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/crdt-collab",
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(badReqRes.status, 400);
    assert.equal(badReqRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthRes = await handleGetCrdtCollab(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/crdt-collab?teamId=team_alpha",
      ),
      {
        service,
        authDeps: makeAuthDeps({
          getSessionUserId: async () => null,
        }),
      },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed x-tenant-id header
    const spoofRes = await handleGetCrdtCollab(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/crdt-collab?teamId=team_alpha",
        { headers: { "x-tenant-id": "team_alpha" } },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 403 non-member team
    const nonMemberRes = await handleGetCrdtCollab(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/crdt-collab?teamId=team_other",
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(nonMemberRes.status, 403);
    assert.equal(nonMemberRes.headers.get("cache-control"), "no-store");
  });
});
