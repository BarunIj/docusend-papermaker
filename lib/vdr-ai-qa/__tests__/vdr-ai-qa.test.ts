import assert from "node:assert/strict";
import test from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  handleDeleteVdrAiQa,
  handleGetVdrAiQa,
  handlePatchVdrAiQa,
  handlePostVdrAiQa,
} from "@/app/api/v2/docusend_papermaker/vdr-ai-qa/handlers";
import {
  signVdrAiQaAuditChecksum,
  verifyVdrAiQaAuditChecksum,
} from "../crypto";
import {
  PrismaVdrAiQaRepository,
  type CreateVdrAiQaRepoInput,
  type UpdateVdrAiQaRepoInput,
  type VdrAiQaPrismaClient,
  type VdrAiQaRepository,
} from "../repository";
import {
  fuseChunksWithR22PreFilter,
  VDR_AI_QA_EVENT_TYPE,
  VdrAiQaService,
} from "../service";
import type { VdrAiQaQueryRecord } from "../types";

function makeAuthDeps(
  role: "MEMBER" | "MANAGER" | "ADMIN" = "ADMIN",
  teamId = "team_alpha",
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_u, t) =>
      t === teamId ? { role, status: "ACTIVE", blockedAt: null } : null,
  };
}

class HarnessVdrRepo implements VdrAiQaRepository {
  private readonly store = new Map<string, VdrAiQaQueryRecord>();
  private seq = 1;

  async findByIdempotencyKey(teamId: string, key: string) {
    for (const r of this.store.values()) {
      if (r.teamId === teamId && r.idempotencyKey === key) return r;
    }
    return null;
  }

  async findById(teamId: string, id: string) {
    const r = this.store.get(id);
    return r && r.teamId === teamId ? r : null;
  }

  async list(params: { teamId: string; dataroomId?: string; limit: number }) {
    return Array.from(this.store.values())
      .filter(
        (r) =>
          r.teamId === params.teamId &&
          (!params.dataroomId || r.dataroomId === params.dataroomId),
      )
      .slice(0, params.limit);
  }

  async createWithCitations(input: CreateVdrAiQaRepoInput) {
    const id = `qa_${this.seq++}`;
    const now = new Date();
    const record: VdrAiQaQueryRecord = {
      id,
      teamId: input.teamId,
      dataroomId: input.dataroomId,
      idempotencyKey: input.idempotencyKey,
      question: input.question,
      answerText: input.answerText,
      citationCount: input.citationCount,
      degradedMode: input.degradedMode,
      status: input.status,
      version: 1,
      auditChecksum: input.auditChecksum,
      payloadJson: input.payloadJson,
      createdByUserId: input.createdByUserId,
      createdAt: now,
      updatedAt: now,
      citations: input.citations.map((c, idx) => ({
        id: `cit_${id}_${idx}`,
        queryId: id,
        teamId: input.teamId,
        documentId: c.documentId,
        pageNumber: c.pageNumber,
        snippet: c.snippet,
        rrfScore: c.rrfScore,
        createdAt: now,
      })),
    };
    this.store.set(id, record);
    return record;
  }

  async updateOptimistic(input: UpdateVdrAiQaRepoInput) {
    const cur = this.store.get(input.id);
    if (
      !cur ||
      cur.teamId !== input.teamId ||
      cur.version !== input.expectedVersion
    ) {
      return null;
    }
    const next: VdrAiQaQueryRecord = {
      ...cur,
      status: input.status,
      auditChecksum: input.auditChecksum,
      payloadJson: input.payloadJson,
      version: cur.version + 1,
      updatedAt: new Date(),
    };
    this.store.set(input.id, next);
    return next;
  }

  async deleteCascade(teamId: string, id: string) {
    const cur = this.store.get(id);
    if (!cur || cur.teamId !== teamId) return false;
    this.store.delete(id);
    return true;
  }
}

test("R35-F06 PrismaVdrAiQaRepository adapter delegates exact tenant-scoped Prisma calls", async () => {
  const calls: string[] = [];
  const fakeRecord: VdrAiQaQueryRecord = {
    id: "qa_live_1",
    teamId: "team_alpha",
    dataroomId: "vdr_1",
    idempotencyKey: "idem_live_1",
    question: "What is the cap?",
    answerText: "Grounded answer",
    citationCount: 1,
    degradedMode: false,
    status: "COMPLETED",
    version: 1,
    auditChecksum: "abc",
    payloadJson: {},
    createdByUserId: "user_1",
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockPrisma: VdrAiQaPrismaClient = {
    vdrAiQaQuery: {
      findUnique: async (args) => {
        calls.push(`findUnique:${args.where.teamId_idempotencyKey.teamId}`);
        return fakeRecord;
      },
      findFirst: async (args) => {
        calls.push(`findFirst:${String(args.where.teamId)}`);
        return fakeRecord;
      },
      findMany: async (args) => {
        calls.push(`findMany:${String(args.where.teamId)}`);
        return [fakeRecord];
      },
      create: async (args) => {
        calls.push(`create:${String(args.data.teamId)}`);
        return fakeRecord;
      },
      updateMany: async (args) => {
        calls.push(`updateMany:${String(args.where.version)}`);
        return { count: 1 };
      },
      deleteMany: async (args) => {
        calls.push(`deleteQuery:${String(args.where.teamId)}`);
        return { count: 1 };
      },
    },
    vdrAiQaCitation: {
      deleteMany: async (args) => {
        calls.push(`deleteCitations:${String(args.where.teamId)}`);
        return { count: 2 };
      },
    },
  };

  const repo = new PrismaVdrAiQaRepository(mockPrisma);
  assert.ok(await repo.findByIdempotencyKey("team_alpha", "idem_live_1"));
  assert.ok(await repo.list({ teamId: "team_alpha", limit: 10 }));
  assert.ok(
    await repo.createWithCitations({
      teamId: "team_alpha",
      dataroomId: "vdr_1",
      idempotencyKey: "idem_live_1",
      question: "Q",
      answerText: "A",
      citationCount: 1,
      degradedMode: false,
      status: "COMPLETED",
      auditChecksum: "abc",
      payloadJson: {},
      createdByUserId: "user_1",
      citations: [
        { documentId: "d1", pageNumber: 1, snippet: "s", rrfScore: 0.03 },
      ],
    }),
  );
  assert.ok(
    await repo.updateOptimistic({
      teamId: "team_alpha",
      id: "qa_live_1",
      expectedVersion: 1,
      status: "ARCHIVED",
      auditChecksum: "def",
      payloadJson: {},
    }),
  );
  assert.equal(await repo.deleteCascade("team_alpha", "qa_live_1"), true);
  assert.deepEqual(calls, [
    "findUnique:team_alpha",
    "findMany:team_alpha",
    "create:team_alpha",
    "updateMany:1",
    "findFirst:team_alpha",
    "deleteCitations:team_alpha",
    "deleteQuery:team_alpha",
  ]);
});

test("R35-F06 positive: R22 pre-filter bitmap intersection, RRF fusion, idempotency, CloudEvents 1.0, HMAC", async () => {
  process.env.DOCUSEND_VDR_QA_SIGNING_SECRET =
    "test-vdr-qa-secret-value-123456";
  const ranked = fuseChunksWithR22PreFilter(
    ["doc_ok"],
    [
      {
        documentId: "doc_secret",
        pageNumber: 1,
        snippet: "FORBIDDEN",
        lexicalRank: 1,
        vectorRank: 1,
      },
      {
        documentId: "doc_ok",
        pageNumber: 2,
        snippet: "Allowed clause",
        lexicalRank: 2,
        vectorRank: 1,
      },
    ],
  );
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].documentId, "doc_ok");

  const sig = signVdrAiQaAuditChecksum({ a: 1, b: 2 });
  assert.equal(verifyVdrAiQaAuditChecksum({ b: 2, a: 1 }, sig), true);
  assert.equal(verifyVdrAiQaAuditChecksum({ a: 1, b: 3 }, sig), false);

  const service = new VdrAiQaService(new HarnessVdrRepo());
  const first = await service.executeQuery({
    teamId: "team_alpha",
    actorUserId: "user_1",
    dataroomId: "vdr_1",
    question: "What is the liquidation preference?",
    idempotencyKey: "idem_f06_001",
    allowedDocumentIds: ["doc_ok"],
    candidateChunks: [
      {
        documentId: "doc_ok",
        pageNumber: 2,
        snippet: "1x non-participating",
        lexicalRank: 1,
        vectorRank: 1,
      },
    ],
  });
  assert.equal(first.idempotentReplay, false);
  assert.equal(first.cloudEvent.specversion, "1.0");
  assert.equal(first.cloudEvent.type, VDR_AI_QA_EVENT_TYPE);

  const replay = await service.executeQuery({
    teamId: "team_alpha",
    actorUserId: "user_1",
    dataroomId: "vdr_1",
    question: "What is the liquidation preference?",
    idempotencyKey: "idem_f06_001",
    allowedDocumentIds: ["doc_ok"],
    candidateChunks: [
      {
        documentId: "doc_ok",
        pageNumber: 2,
        snippet: "1x non-participating",
        lexicalRank: 1,
        vectorRank: 1,
      },
    ],
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.record.id, first.record.id);
});

test("R35-F06 negative: missing env signing secret fails closed, circuit breaker & rate limiter per-tenant", async () => {
  const prevA = process.env.DOCUSEND_VDR_QA_SIGNING_SECRET;
  const prevB = process.env.DOCUSEND_SIGNING_SECRET;
  const prevC = process.env.NEXTAUTH_SECRET;
  delete process.env.DOCUSEND_VDR_QA_SIGNING_SECRET;
  delete process.env.DOCUSEND_SIGNING_SECRET;
  delete process.env.NEXTAUTH_SECRET;
  try {
    assert.throws(() => signVdrAiQaAuditChecksum({ k: 1 }), EnvConfigError);
  } finally {
    if (prevA !== undefined) process.env.DOCUSEND_VDR_QA_SIGNING_SECRET = prevA;
    if (prevB !== undefined) process.env.DOCUSEND_SIGNING_SECRET = prevB;
    if (prevC !== undefined) process.env.NEXTAUTH_SECRET = prevC;
  }

  const cb = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
  for (let i = 0; i < 5; i += 1) cb.recordFailure("team_a", 1000 + i * 100);
  assert.equal(cb.isOpen("team_a", 2000), true);
  assert.equal(cb.isOpen("team_b", 2000), false);

  const rl = new TenantTokenBucketRateLimiter(1, 0.1);
  assert.equal(rl.consume("team_a", 1, 1000).allowed, true);
  assert.equal(rl.consume("team_a", 1, 1000).allowed, false);
  assert.equal(rl.consume("team_b", 1, 1000).allowed, true);
});

test("R35-F06 API routes: Zod 400, 401, 403 spoofed/RBAC, 409 lock, SSE stream, 200/201 CRUD & cascade delete", async () => {
  process.env.DOCUSEND_VDR_QA_SIGNING_SECRET =
    "test-vdr-qa-secret-value-123456";
  const service = new VdrAiQaService(new HarnessVdrRepo());

  const unauth = await handleGetVdrAiQa(
    new Request(
      "http://localhost/api/v2/docusend_papermaker/vdr-ai-qa?teamId=team_alpha",
    ),
    {
      service,
      authDeps: {
        getSessionUserId: async () => null,
        findRestrictedToken: async () => null,
        findUserTeamMembership: async () => null,
      },
    },
  );
  assert.equal(unauth.status, 401);

  const spoofed = await handleGetVdrAiQa(
    new Request(
      "http://localhost/api/v2/docusend_papermaker/vdr-ai-qa?teamId=team_alpha",
      {
        headers: { "x-tenant-id": "team_evil" },
      },
    ),
    { service, authDeps: makeAuthDeps("ADMIN") },
  );
  assert.equal(spoofed.status, 403);

  const badBody = await handlePostVdrAiQa(
    new Request(
      "http://localhost/api/v2/docusend_papermaker/vdr-ai-qa?teamId=team_alpha",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "x" }),
      },
    ),
    { service, authDeps: makeAuthDeps("MANAGER") },
  );
  assert.equal(badBody.status, 400);

  const sseRes = await handlePostVdrAiQa(
    new Request(
      "http://localhost/api/v2/docusend_papermaker/vdr-ai-qa?teamId=team_alpha&stream=true",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify({
          dataroomId: "vdr_1",
          question: "What is the board seat count?",
          allowedDocumentIds: ["doc_1"],
          candidateChunks: [
            {
              documentId: "doc_1",
              pageNumber: 1,
              snippet: "5 board seats",
              lexicalRank: 1,
              vectorRank: 1,
            },
          ],
        }),
      },
    ),
    { service, authDeps: makeAuthDeps("MANAGER") },
  );
  assert.equal(sseRes.status, 201);
  assert.ok(
    (sseRes.headers.get("content-type") ?? "").includes("text/event-stream"),
  );
  const sseText = await sseRes.text();
  assert.ok(sseText.includes("event: completed"));

  const listRes = await handleGetVdrAiQa(
    new Request(
      "http://localhost/api/v2/docusend_papermaker/vdr-ai-qa?teamId=team_alpha",
    ),
    { service, authDeps: makeAuthDeps("MEMBER") },
  );
  assert.equal(listRes.status, 200);
  const listJson = (await listRes.json()) as { data: VdrAiQaQueryRecord[] };
  assert.equal(listJson.data.length, 1);
  const createdId = listJson.data[0].id;

  const lockConflict = await handlePatchVdrAiQa(
    new Request(
      "http://localhost/api/v2/docusend_papermaker/vdr-ai-qa?teamId=team_alpha",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: createdId,
          expectedVersion: 99,
          status: "ARCHIVED",
        }),
      },
    ),
    { service, authDeps: makeAuthDeps("MANAGER") },
  );
  assert.equal(lockConflict.status, 409);

  const delDenied = await handleDeleteVdrAiQa(
    new Request(
      `http://localhost/api/v2/docusend_papermaker/vdr-ai-qa?teamId=team_alpha&id=${createdId}`,
      { method: "DELETE" },
    ),
    { service, authDeps: makeAuthDeps("MANAGER") },
  );
  assert.equal(delDenied.status, 403);

  const delOk = await handleDeleteVdrAiQa(
    new Request(
      `http://localhost/api/v2/docusend_papermaker/vdr-ai-qa?teamId=team_alpha&id=${createdId}`,
      { method: "DELETE" },
    ),
    { service, authDeps: makeAuthDeps("ADMIN") },
  );
  assert.equal(delOk.status, 200);
});
