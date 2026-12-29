import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type {
  AuthDependencies,
  AuthenticatedTeamContext,
} from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/graph-rag/handlers";
import {
  computeGraphEntityChecksum,
  verifyGraphEntityChecksum,
} from "@/lib/graph-rag/crypto";
import {
  InMemoryGraphRagRepository,
  PrismaGraphRagRepository,
  type PrismaGraphRagClient,
  type PrismaGraphSyncEntityRow,
} from "@/lib/graph-rag/repository";
import {
  assertAcyclicGraph,
  detectGraphCycle,
  GraphRagService,
  traverseMultiHopNeighborhood,
} from "@/lib/graph-rag/service";
import {
  FEATURE_ID,
  GRAPH_RAG_EVENT_TYPE,
  GraphRagServiceError,
  type GraphEdge,
} from "@/lib/graph-rag/types";

const TEST_SECRET = "r35-f28-lightrag-test-signing-secret-32chars";

const ADMIN_ACTOR: AuthenticatedTeamContext = {
  userId: "user_admin_1",
  teamId: "team_alpha",
  role: "ADMIN",
  authMethod: "session",
};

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

describe("R35-F28 GraphRAG DAG cycle detection & 2-hop traversal", () => {
  it("accepts an acyclic directed graph", () => {
    const dag: GraphEdge[] = [
      { from: "doc:1", to: "clause:a", relation: "CONTAINS" },
      { from: "clause:a", to: "entity:acme", relation: "MENTIONS" },
      { from: "doc:1", to: "entity:acme", relation: "INVOLVES" },
    ];
    const result = detectGraphCycle(dag);
    assert.equal(result.hasCycle, false);
    assert.deepEqual(result.cyclePath, []);
    assert.doesNotThrow(() => assertAcyclicGraph(dag));
  });

  it("rejects self-loop and multi-node cycles with 400 GRAPH_CYCLE_DETECTED", () => {
    const selfLoop: GraphEdge[] = [
      { from: "node:a", to: "node:a", relation: "SELF" },
    ];
    assert.throws(
      () => assertAcyclicGraph(selfLoop),
      (err: unknown) =>
        err instanceof GraphRagServiceError &&
        err.httpStatus === 400 &&
        err.code === "GRAPH_CYCLE_DETECTED",
    );

    const threeNodeCycle: GraphEdge[] = [
      { from: "A", to: "B", relation: "LINKS" },
      { from: "B", to: "C", relation: "LINKS" },
      { from: "C", to: "A", relation: "LINKS" },
    ];
    const detection = detectGraphCycle(threeNodeCycle);
    assert.equal(detection.hasCycle, true);
    assert.ok(detection.cyclePath.length >= 3);

    assert.throws(
      () => assertAcyclicGraph(threeNodeCycle),
      (err: unknown) =>
        err instanceof GraphRagServiceError &&
        err.httpStatus === 400 &&
        err.code === "GRAPH_CYCLE_DETECTED",
    );
  });

  it("traverses exact 2-hop neighborhood and excludes 3-hop nodes", () => {
    const edges: GraphEdge[] = [
      { from: "doc:root", to: "hop1:a", relation: "R1" },
      { from: "hop1:a", to: "hop2:b", relation: "R2" },
      { from: "hop2:b", to: "hop3:c", relation: "R3" },
    ];
    const neighborhood = traverseMultiHopNeighborhood(edges, "doc:root", 2);
    assert.equal(neighborhood.rootEntityKey, "doc:root");
    assert.equal(neighborhood.maxHops, 2);
    assert.deepEqual(neighborhood.nodes, ["doc:root", "hop1:a", "hop2:b"]);
    assert.equal(neighborhood.edges.length, 2);
    assert.deepEqual(neighborhood.hopMap, {
      "doc:root": 0,
      "hop1:a": 1,
      "hop2:b": 2,
    });
  });
});

describe("R35-F28 GraphRAG HMAC-SHA256 crypto", () => {
  it("computes deterministic HMAC-SHA256 checksum and detects tampering", () => {
    const payload = {
      teamId: "team_alpha",
      idempotencyKey: "idem-1",
      entityKey: "doc:1",
      entityType: "DOCUMENT",
      edgesJson: [{ from: "doc:1", to: "clause:1", relation: "HAS" }],
      hopDepth: 2,
      queryP95Ms: 85,
      status: "INDEXED" as const,
      version: 1,
      payloadJson: { b: 2, a: 1 },
    };

    const checksum1 = computeGraphEntityChecksum(payload, TEST_SECRET);
    const checksum2 = computeGraphEntityChecksum(
      { ...payload, payloadJson: { a: 1, b: 2 } },
      TEST_SECRET,
    );

    assert.equal(checksum1.length, 64);
    assert.match(checksum1, /^[a-f0-9]{64}$/);
    assert.equal(checksum1, checksum2);
    assert.equal(
      verifyGraphEntityChecksum(payload, checksum1, TEST_SECRET),
      true,
    );
    assert.equal(
      verifyGraphEntityChecksum(
        { ...payload, status: "STALE" },
        checksum1,
        TEST_SECRET,
      ),
      false,
    );
  });

  it("throws EnvConfigError when no signing secret is configured", () => {
    const prevGraph = process.env.GRAPH_RAG_SIGNING_SECRET;
    const prevDoc = process.env.DOCUSEND_SIGNING_SECRET;
    const prevNext = process.env.NEXTAUTH_SECRET;
    delete process.env.GRAPH_RAG_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    try {
      assert.throws(
        () =>
          computeGraphEntityChecksum({
            teamId: "team_alpha",
            idempotencyKey: "idem-missing",
            entityKey: "doc:1",
            entityType: "DOCUMENT",
            edgesJson: [],
            hopDepth: 2,
            queryP95Ms: 85,
            status: "INDEXED",
            version: 1,
            payloadJson: {},
          }),
        EnvConfigError,
      );
    } finally {
      if (prevGraph !== undefined) {
        process.env.GRAPH_RAG_SIGNING_SECRET = prevGraph;
      }
      if (prevDoc !== undefined) {
        process.env.DOCUSEND_SIGNING_SECRET = prevDoc;
      }
      if (prevNext !== undefined) {
        process.env.NEXTAUTH_SECRET = prevNext;
      }
    }
  });
});

describe("R35-F28 GraphRagService resilience, idempotency, locking & tenant isolation", () => {
  let repo: InMemoryGraphRagRepository;
  let service: GraphRagService;

  beforeEach(() => {
    repo = new InMemoryGraphRagRepository();
    service = new GraphRagService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
  });

  it("enforces idempotency deduplication and emits CloudEvents 1.0", async () => {
    const first = await service.createEntity(ADMIN_ACTOR, {
      teamId: "team_alpha",
      idempotencyKey: "idem-dedup-1",
      entityKey: "doc:100",
      entityType: "DOCUMENT",
      edgesJson: [{ from: "doc:100", to: "clause:1", relation: "CONTAINS" }],
      hopDepth: 2,
      queryP95Ms: 75,
      status: "INDEXED",
      payloadJson: { tag: "initial" },
    });

    assert.equal(first.idempotentReplay, false);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, GRAPH_RAG_EVENT_TYPE);
    assert.equal(first.event.data.featureId, FEATURE_ID);

    const replay = await service.createEntity(ADMIN_ACTOR, {
      teamId: "team_alpha",
      idempotencyKey: "idem-dedup-1",
      entityKey: "doc:100",
      entityType: "DOCUMENT",
      edgesJson: [{ from: "doc:100", to: "clause:1", relation: "CONTAINS" }],
      hopDepth: 2,
      queryP95Ms: 75,
      status: "INDEXED",
      payloadJson: { tag: "initial" },
    });

    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.entity.id, first.entity.id);
  });

  it("enforces tenant isolation across teams", async () => {
    await assert.rejects(
      () =>
        service.listEntities(ADMIN_ACTOR, {
          teamId: "team_beta",
        }),
      (err: unknown) =>
        err instanceof GraphRagServiceError &&
        err.httpStatus === 403 &&
        err.code === "TENANT_ISOLATION_VIOLATION",
    );
  });

  it("rejects stale expectedVersion with 409 VERSION_CONFLICT", async () => {
    const created = await service.createEntity(ADMIN_ACTOR, {
      teamId: "team_alpha",
      idempotencyKey: "idem-lock-1",
      entityKey: "doc:lock",
      entityType: "DOCUMENT",
      edgesJson: [],
      hopDepth: 2,
      queryP95Ms: 85,
      status: "INDEXED",
      payloadJson: {},
    });

    const updated = await service.updateEntity(ADMIN_ACTOR, {
      teamId: "team_alpha",
      id: created.entity.id,
      expectedVersion: 1,
      status: "ENRICHING",
    });
    assert.equal(updated.entity.version, 2);

    await assert.rejects(
      () =>
        service.updateEntity(ADMIN_ACTOR, {
          teamId: "team_alpha",
          id: created.entity.id,
          expectedVersion: 1,
          status: "STALE",
        }),
      (err: unknown) =>
        err instanceof GraphRagServiceError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );
  });

  it("enforces token-bucket rate limiting with 429", async () => {
    const tightLimiter = new TenantTokenBucketRateLimiter(2, 0.1);
    const limitedService = new GraphRagService({
      repository: repo,
      rateLimiter: tightLimiter,
      signingSecret: TEST_SECRET,
      now: () => 1_700_000_000_000,
    });

    await limitedService.listEntities(ADMIN_ACTOR, { teamId: "team_alpha" });
    await limitedService.listEntities(ADMIN_ACTOR, { teamId: "team_alpha" });

    await assert.rejects(
      () => limitedService.listEntities(ADMIN_ACTOR, { teamId: "team_alpha" }),
      (err: unknown) =>
        err instanceof GraphRagServiceError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMIT_EXCEEDED",
    );
  });

  it("opens sliding-window circuit breaker after 5 failures in 30s", async () => {
    let clock = 1_700_000_000_000;
    const failingRepo: InMemoryGraphRagRepository = Object.assign(
      new InMemoryGraphRagRepository(),
      {
        async findByIdempotencyKey() {
          throw new Error("Simulated DB outage");
        },
        async listByTeam() {
          throw new Error("Simulated DB outage");
        },
      },
    );

    const cbService = new GraphRagService({
      repository: failingRepo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      signingSecret: TEST_SECRET,
      now: () => clock,
    });

    for (let i = 0; i < 5; i++) {
      clock += 1000;
      await assert.rejects(
        () =>
          cbService.createEntity(ADMIN_ACTOR, {
            teamId: "team_alpha",
            idempotencyKey: `idem-fail-${i}`,
            entityKey: `doc:${i}`,
            entityType: "DOCUMENT",
            edgesJson: [],
            hopDepth: 2,
            queryP95Ms: 85,
            status: "INDEXED",
            payloadJson: {},
          }),
        /Simulated DB outage/,
      );
    }

    // Circuit is now open: mutations fail fast with 503, list returns degraded
    await assert.rejects(
      () =>
        cbService.createEntity(ADMIN_ACTOR, {
          teamId: "team_alpha",
          idempotencyKey: "idem-fail-open",
          entityKey: "doc:open",
          entityType: "DOCUMENT",
          edgesJson: [],
          hopDepth: 2,
          queryP95Ms: 85,
          status: "INDEXED",
          payloadJson: {},
        }),
      (err: unknown) =>
        err instanceof GraphRagServiceError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_BREAKER_OPEN",
    );

    const degradedList = await cbService.listEntities(ADMIN_ACTOR, {
      teamId: "team_alpha",
    });
    assert.equal(degradedList.degraded, true);
    assert.deepEqual(degradedList.items, []);
  });
});

describe("R35-F28 PrismaGraphRagRepository mock Prisma delegation", () => {
  it("delegates create, findUnique, findFirst, findMany, updateMany, and deleteMany to prisma.graphSyncEntity", async () => {
    const calls: string[] = [];
    const now = new Date("2026-12-18T12:00:00.000Z");

    const sampleRow: PrismaGraphSyncEntityRow = {
      id: "gse_prisma_1",
      teamId: "team_alpha",
      idempotencyKey: "idem-prisma-1",
      entityKey: "doc:prisma",
      entityType: "DOCUMENT",
      edgesJson: [{ from: "doc:prisma", to: "clause:1", relation: "HAS" }],
      hopDepth: 2,
      queryP95Ms: 80,
      status: "INDEXED",
      version: 1,
      auditChecksum: "a".repeat(64),
      payloadJson: { ok: true },
      createdByUserId: "user_admin_1",
      createdAt: now,
      updatedAt: now,
    };

    const mockPrisma: PrismaGraphRagClient = {
      graphSyncEntity: {
        async findFirst(args) {
          calls.push(`findFirst:${args.where.teamId}:${args.where.id}`);
          return { ...sampleRow, version: 2, status: "STALE" };
        },
        async findUnique(args) {
          calls.push(
            `findUnique:${args.where.teamId_idempotencyKey.teamId}:${args.where.teamId_idempotencyKey.idempotencyKey}`,
          );
          return sampleRow;
        },
        async findMany(args) {
          calls.push(`findMany:${args.where.teamId}:${args.take}`);
          return [sampleRow];
        },
        async create(args) {
          calls.push(`create:${args.data.teamId}:${args.data.entityKey}`);
          return sampleRow;
        },
        async updateMany(args) {
          calls.push(
            `updateMany:${args.where.teamId}:${args.where.id}:v${args.where.version}`,
          );
          assert.deepEqual(args.data.version, { increment: 1 });
          return { count: 1 };
        },
        async deleteMany(args) {
          calls.push(`deleteMany:${args.where.teamId}:${args.where.id}`);
          return { count: 1 };
        },
      },
    };

    const prismaRepo = new PrismaGraphRagRepository(async () => mockPrisma);

    const created = await prismaRepo.create({
      teamId: "team_alpha",
      idempotencyKey: "idem-prisma-1",
      entityKey: "doc:prisma",
      entityType: "DOCUMENT",
      edgesJson: [{ from: "doc:prisma", to: "clause:1", relation: "HAS" }],
      hopDepth: 2,
      queryP95Ms: 80,
      status: "INDEXED",
      version: 1,
      auditChecksum: "a".repeat(64),
      payloadJson: { ok: true },
      createdByUserId: "user_admin_1",
    });
    assert.equal(created.id, "gse_prisma_1");

    const byIdem = await prismaRepo.findByIdempotencyKey(
      "team_alpha",
      "idem-prisma-1",
    );
    assert.equal(byIdem?.entityKey, "doc:prisma");

    const listed = await prismaRepo.listByTeam({
      teamId: "team_alpha",
      limit: 10,
    });
    assert.equal(listed.length, 1);

    const updated = await prismaRepo.updateWithOptimisticLock(
      "team_alpha",
      "gse_prisma_1",
      1,
      { status: "STALE", auditChecksum: "b".repeat(64) },
    );
    assert.equal(updated?.version, 2);

    const deleted = await prismaRepo.delete("team_alpha", "gse_prisma_1");
    assert.equal(deleted, true);

    assert.deepEqual(calls, [
      "create:team_alpha:doc:prisma",
      "findUnique:team_alpha:idem-prisma-1",
      "findMany:team_alpha:10",
      "updateMany:team_alpha:gse_prisma_1:v1",
      "findFirst:team_alpha:gse_prisma_1",
      "deleteMany:team_alpha:gse_prisma_1",
    ]);
  });
});

describe("R35-F28 HTTP route handlers (Web Response + Cache-Control: no-store)", () => {
  let service: GraphRagService;
  let authDeps: AuthDependencies;

  beforeEach(() => {
    service = new GraphRagService({
      repository: new InMemoryGraphRagRepository(),
      signingSecret: TEST_SECRET,
    });
    authDeps = makeAuthDeps();
  });

  it("handles full 201/200 CRUD lifecycle with Cache-Control: no-store", async () => {
    const createReq = new Request(
      "https://example.test/api/v2/docusend_papermaker/graph-rag",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "http-idem-1",
          entityKey: "doc:http",
          edgesJson: [
            { from: "doc:http", to: "clause:1", relation: "CONTAINS" },
            { from: "clause:1", to: "org:signet", relation: "NAMES" },
          ],
          hopDepth: 2,
        }),
      },
    );

    const createRes = await handlePost(createReq, { service, authDeps });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createBody = (await createRes.json()) as {
      entity: { id: string; version: number; status: string };
      event: { type: string };
      neighborhood: { nodes: string[] };
    };
    assert.equal(createBody.event.type, GRAPH_RAG_EVENT_TYPE);
    assert.deepEqual(createBody.neighborhood.nodes, [
      "doc:http",
      "clause:1",
      "org:signet",
    ]);

    const listRes = await handleGet(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/graph-rag?teamId=team_alpha&rootNode=doc:http&maxHops=2",
      ),
      { service, authDeps },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");
    const listBody = (await listRes.json()) as { total: number };
    assert.equal(listBody.total, 1);

    const patchRes = await handlePatch(
      new Request("https://example.test/api/v2/docusend_papermaker/graph-rag", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: createBody.entity.id,
          expectedVersion: 1,
          status: "ENRICHING",
        }),
      }),
      { service, authDeps },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // Stale version conflict -> 409
    const conflictRes = await handlePatch(
      new Request("https://example.test/api/v2/docusend_papermaker/graph-rag", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: createBody.entity.id,
          expectedVersion: 1,
          status: "STALE",
        }),
      }),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    const delRes = await handleDelete(
      new Request(
        `https://example.test/api/v2/docusend_papermaker/graph-rag?teamId=team_alpha&id=${createBody.entity.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(delRes.status, 200);
    assert.equal(delRes.headers.get("cache-control"), "no-store");
  });

  it("returns 400 on cyclic edges and validation failures", async () => {
    const cyclicRes = await handlePost(
      new Request("https://example.test/api/v2/docusend_papermaker/graph-rag", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "http-cycle-1",
          entityKey: "A",
          edgesJson: [
            { from: "A", to: "B", relation: "NEXT" },
            { from: "B", to: "A", relation: "LOOP" },
          ],
        }),
      }),
      { service, authDeps },
    );
    assert.equal(cyclicRes.status, 400);
    assert.equal(cyclicRes.headers.get("cache-control"), "no-store");
    const cyclicBody = (await cyclicRes.json()) as { error: { code: string } };
    assert.equal(cyclicBody.error.code, "GRAPH_CYCLE_DETECTED");
  });

  it("returns 401 when unauthenticated and 403 on spoofed headers or insufficient role", async () => {
    const unauthDeps = makeAuthDeps({
      getSessionUserId: async () => null,
    });
    const unauthRes = await handleGet(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/graph-rag?teamId=team_alpha",
      ),
      { service, authDeps: unauthDeps },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    const spoofRes = await handleGet(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/graph-rag?teamId=team_alpha",
        { headers: { "x-tenant-id": "team_evil" } },
      ),
      { service, authDeps },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    const memberOnlyDeps = makeAuthDeps({
      findUserTeamMembership: async () => ({
        role: "MEMBER",
        status: "ACTIVE",
        blockedAt: null,
      }),
    });
    const forbiddenPost = await handlePost(
      new Request("https://example.test/api/v2/docusend_papermaker/graph-rag", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "http-member-1",
          entityKey: "doc:member",
          edgesJson: [],
        }),
      }),
      { service, authDeps: memberOnlyDeps },
    );
    assert.equal(forbiddenPost.status, 403);
    assert.equal(forbiddenPost.headers.get("cache-control"), "no-store");
  });
});
