import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/ma-readiness-scorer/handlers";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import {
  computeAuditChecksum,
  resolveMaReadinessSigningSecret,
  verifyAuditChecksum,
} from "../crypto";
import {
  type CreateRecordPersistenceInput,
  type MaReadinessScorerRepository,
  PrismaMaReadinessScorerRepository,
  type UpdateRecordPersistenceInput,
} from "../repository";
import {
  MaReadinessScorerError,
  MaReadinessScorerService,
  SECTOR_TAXONOMY_CHECKLISTS,
  evaluateChecklistCoverage,
} from "../service";
import {
  FEATURE_ID,
  type ListMaReadinessScoresInput,
  MA_READINESS_EVENT_TYPE,
  type MaReadinessScoreRecord,
} from "../types";

const TEST_SECRET = "test-signing-secret-r35-f42-minimum-32-chars";

class InMemoryMaReadinessRepo implements MaReadinessScorerRepository {
  private readonly rows = new Map<string, MaReadinessScoreRecord>();
  private seq = 1;
  public shouldFail = false;

  async findById(
    id: string,
    teamId: string,
  ): Promise<MaReadinessScoreRecord | null> {
    if (this.shouldFail) throw new Error("Simulated database outage");
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return { ...row };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<MaReadinessScoreRecord | null> {
    if (this.shouldFail) throw new Error("Simulated database outage");
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return { ...row };
      }
    }
    return null;
  }

  async listByTeam(
    input: ListMaReadinessScoresInput,
  ): Promise<MaReadinessScoreRecord[]> {
    if (this.shouldFail) throw new Error("Simulated database outage");
    const results: MaReadinessScoreRecord[] = [];
    for (const row of this.rows.values()) {
      if (row.teamId !== input.teamId) continue;
      if (input.sectorTaxonomy && row.sectorTaxonomy !== input.sectorTaxonomy) {
        continue;
      }
      if (input.status && row.status !== input.status) continue;
      results.push({ ...row });
    }
    return results.slice(0, input.limit ?? 50);
  }

  async create(
    input: CreateRecordPersistenceInput,
  ): Promise<MaReadinessScoreRecord> {
    if (this.shouldFail) throw new Error("Simulated database outage");
    const now = new Date();
    const record: MaReadinessScoreRecord = {
      id: `score_${this.seq++}`,
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      sectorTaxonomy: input.sectorTaxonomy,
      coveragePct: input.coveragePct,
      missingDocsJson: [...input.missingDocsJson],
      status: input.status,
      version: input.version,
      auditChecksum: input.auditChecksum,
      payloadJson: { ...input.payloadJson },
      createdByUserId: input.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    return { ...record };
  }

  async updateWithVersion(
    input: UpdateRecordPersistenceInput,
  ): Promise<MaReadinessScoreRecord | null> {
    if (this.shouldFail) throw new Error("Simulated database outage");
    const existing = this.rows.get(input.id);
    if (
      !existing ||
      existing.teamId !== input.teamId ||
      existing.version !== input.expectedVersion
    ) {
      return null;
    }
    const updated: MaReadinessScoreRecord = {
      ...existing,
      sectorTaxonomy: input.sectorTaxonomy,
      coveragePct: input.coveragePct,
      missingDocsJson: [...input.missingDocsJson],
      status: input.status,
      version: input.version,
      auditChecksum: input.auditChecksum,
      payloadJson: { ...input.payloadJson },
      updatedAt: new Date(),
    };
    this.rows.set(updated.id, updated);
    return { ...updated };
  }

  async deleteById(id: string, teamId: string): Promise<boolean> {
    if (this.shouldFail) throw new Error("Simulated database outage");
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    this.rows.delete(id);
    return true;
  }
}

function makeAuthDeps(overrides?: Partial<AuthDependencies>): AuthDependencies {
  return {
    getSessionUserId: async () => "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_userId, teamId) => {
      if (teamId === "team_a") {
        return { role: "ADMIN", status: "ACTIVE", blockedAt: null };
      }
      return null;
    },
    ...(overrides ?? {}),
  };
}

describe("R35-F42 Coverage Scoring", () => {
  it("marks >=85% coverage as READY", () => {
    const checklist = SECTOR_TAXONOMY_CHECKLISTS.SAAS;
    const result = evaluateChecklistCoverage({
      sectorTaxonomy: "saas",
      presentDocs: checklist.slice(0, 9),
    });
    assert.equal(result.sectorTaxonomy, "SAAS");
    assert.equal(result.coveragePct, 90);
    assert.equal(result.status, "READY");
    assert.equal(result.missingDocs.length, 1);
  });

  it("marks <85% and >0% coverage as NEEDS_REMEDIATION", () => {
    const checklist = SECTOR_TAXONOMY_CHECKLISTS.FINTECH;
    const result = evaluateChecklistCoverage({
      sectorTaxonomy: "FINTECH",
      presentDocs: checklist.slice(0, 5),
    });
    assert.equal(result.coveragePct, 50);
    assert.equal(result.status, "NEEDS_REMEDIATION");
    assert.equal(result.missingDocs.length, 5);
  });

  it("marks 0% coverage as INCOMPLETE", () => {
    const result = evaluateChecklistCoverage({
      sectorTaxonomy: "HEALTHCARE",
      presentDocs: [],
    });
    assert.equal(result.coveragePct, 0);
    assert.equal(result.status, "INCOMPLETE");
    assert.equal(
      result.missingDocs.length,
      SECTOR_TAXONOMY_CHECKLISTS.HEALTHCARE.length,
    );
  });
});

describe("R35-F42 Crypto Helpers", () => {
  it("computes and verifies deterministic HMAC-SHA256 checksum", () => {
    const input = {
      teamId: "team_a",
      idempotencyKey: "key_1",
      sectorTaxonomy: "SAAS",
      coveragePct: 90,
      missingDocs: ["tax_returns_3y"],
      status: "READY",
      version: 1,
      payloadJson: { b: 2, a: 1 },
    };
    const checksum = computeAuditChecksum(input, TEST_SECRET);
    assert.equal(checksum.length, 64);
    assert.equal(verifyAuditChecksum(input, checksum, TEST_SECRET), true);
    assert.equal(
      verifyAuditChecksum({ ...input, coveragePct: 80 }, checksum, TEST_SECRET),
      false,
    );
  });

  it("throws EnvConfigError when signing secret env vars are missing", () => {
    const saved = {
      a: process.env.MA_READINESS_SCORER_SIGNING_SECRET,
      b: process.env.DOCUSEND_SIGNING_SECRET,
      c: process.env.NEXTAUTH_SECRET,
    };
    delete process.env.MA_READINESS_SCORER_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(() => resolveMaReadinessSigningSecret(), EnvConfigError);
    } finally {
      if (saved.a !== undefined) {
        process.env.MA_READINESS_SCORER_SIGNING_SECRET = saved.a;
      }
      if (saved.b !== undefined) {
        process.env.DOCUSEND_SIGNING_SECRET = saved.b;
      }
      if (saved.c !== undefined) {
        process.env.NEXTAUTH_SECRET = saved.c;
      }
    }
  });
});

describe("R35-F42 Service Resilience & Tenant Isolation", () => {
  it("deduplicates by [teamId, idempotencyKey] and emits CloudEvents 1.0", async () => {
    const repo = new InMemoryMaReadinessRepo();
    const service = new MaReadinessScorerService({
      repository: repo,
      secretResolver: () => TEST_SECRET,
    });

    const first = await service.createScore(
      {
        teamId: "team_a",
        idempotencyKey: "idem-1",
        sectorTaxonomy: "SAAS",
        presentDocs: SECTOR_TAXONOMY_CHECKLISTS.SAAS.slice(0, 9),
      },
      "user_1",
    );
    assert.equal(first.deduplicated, false);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, MA_READINESS_EVENT_TYPE);
    assert.equal(first.event.data.featureId, FEATURE_ID);

    const second = await service.createScore(
      {
        teamId: "team_a",
        idempotencyKey: "idem-1",
        sectorTaxonomy: "SAAS",
        presentDocs: [],
      },
      "user_1",
    );
    assert.equal(second.deduplicated, true);
    assert.equal(second.record.id, first.record.id);
    assert.equal(second.record.coveragePct, 90);
  });

  it("enforces tenant isolation and optimistic locking (409)", async () => {
    const repo = new InMemoryMaReadinessRepo();
    const service = new MaReadinessScorerService({
      repository: repo,
      secretResolver: () => TEST_SECRET,
    });

    const created = await service.createScore(
      {
        teamId: "team_a",
        idempotencyKey: "idem-lock",
        sectorTaxonomy: "FINTECH",
        presentDocs: SECTOR_TAXONOMY_CHECKLISTS.FINTECH.slice(0, 4),
      },
      "user_1",
    );

    await assert.rejects(
      () => service.getScore(created.record.id, "team_other"),
      (err: unknown) =>
        err instanceof MaReadinessScorerError && err.httpStatus === 404,
    );

    await assert.rejects(
      () =>
        service.updateScore(
          {
            id: created.record.id,
            teamId: "team_a",
            expectedVersion: 99,
            status: "READY",
          },
          "user_1",
        ),
      (err: unknown) =>
        err instanceof MaReadinessScorerError && err.httpStatus === 409,
    );
  });

  it("returns 429 when token bucket rate limit is exceeded", async () => {
    const repo = new InMemoryMaReadinessRepo();
    const service = new MaReadinessScorerService({
      repository: repo,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.001),
      secretResolver: () => TEST_SECRET,
      now: () => 1_000_000,
    });

    await service.listScores({ teamId: "team_a" });
    await assert.rejects(
      () => service.listScores({ teamId: "team_a" }),
      (err: unknown) =>
        err instanceof MaReadinessScorerError && err.httpStatus === 429,
    );
  });

  it("opens sliding-window circuit breaker after 5 failures in 30s", async () => {
    const repo = new InMemoryMaReadinessRepo();
    repo.shouldFail = true;
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const service = new MaReadinessScorerService({
      repository: repo,
      circuitBreaker: breaker,
      secretResolver: () => TEST_SECRET,
      now: () => 2_000_000,
    });

    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() => service.listScores({ teamId: "team_a" }));
    }

    await assert.rejects(
      () => service.listScores({ teamId: "team_a" }),
      (err: unknown) =>
        err instanceof MaReadinessScorerError &&
        err.httpStatus === 503 &&
        err.code === "DEGRADED_CIRCUIT_OPEN",
    );
  });
});

describe("R35-F42 Prisma Repository Adapter", () => {
  it("delegates CRUD operations to prisma.maReadinessScore with team scoping", async () => {
    const calls: string[] = [];
    const sampleRow = {
      id: "row_1",
      teamId: "team_a",
      idempotencyKey: "k1",
      sectorTaxonomy: "SAAS",
      coveragePct: 90,
      missingDocsJson: ["tax_returns_3y"],
      status: "READY",
      version: 1,
      auditChecksum: "abc",
      payloadJson: {},
      createdByUserId: "user_1",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const repo = new PrismaMaReadinessScorerRepository(async () => ({
      maReadinessScore: {
        async findFirst(args) {
          calls.push(`findFirst:${JSON.stringify(args)}`);
          return sampleRow;
        },
        async findUnique(args) {
          calls.push(`findUnique:${JSON.stringify(args)}`);
          return sampleRow;
        },
        async findMany(args) {
          calls.push(`findMany:${JSON.stringify(args)}`);
          return [sampleRow];
        },
        async create(args) {
          calls.push(`create:${JSON.stringify(args)}`);
          return sampleRow;
        },
        async updateMany(args) {
          calls.push(`updateMany:${JSON.stringify(args)}`);
          return { count: 1 };
        },
        async deleteMany(args) {
          calls.push(`deleteMany:${JSON.stringify(args)}`);
          return { count: 1 };
        },
      },
    }));

    const created = await repo.create({
      teamId: "team_a",
      idempotencyKey: "k1",
      sectorTaxonomy: "SAAS",
      coveragePct: 90,
      missingDocsJson: ["tax_returns_3y"],
      status: "READY",
      version: 1,
      auditChecksum: "abc",
      payloadJson: {},
      createdByUserId: "user_1",
    });
    assert.equal(created.id, "row_1");
    assert.equal((await repo.findById("row_1", "team_a"))?.teamId, "team_a");
    assert.equal(
      (await repo.findByIdempotencyKey("team_a", "k1"))?.idempotencyKey,
      "k1",
    );
    assert.equal((await repo.listByTeam({ teamId: "team_a" })).length, 1);
    assert.equal(
      (
        await repo.updateWithVersion({
          id: "row_1",
          teamId: "team_a",
          expectedVersion: 1,
          sectorTaxonomy: "SAAS",
          coveragePct: 100,
          missingDocsJson: [],
          status: "READY",
          version: 2,
          auditChecksum: "def",
          payloadJson: {},
        })
      )?.id,
      "row_1",
    );
    assert.equal(await repo.deleteById("row_1", "team_a"), true);
    assert.equal(calls.length, 7);
  });
});

describe("R35-F42 Route Handlers", () => {
  it("supports 201/200/400/401/403/409 and sets Cache-Control: no-store", async () => {
    const repo = new InMemoryMaReadinessRepo();
    const service = new MaReadinessScorerService({
      repository: repo,
      secretResolver: () => TEST_SECRET,
    });
    const authDeps = makeAuthDeps();

    // 400 validation error
    const badRes = await handlePost(
      new Request("https://example.test/api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { service, authDeps },
    );
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("Cache-Control"), "no-store");

    // 401 unauthenticated
    const unauthRes = await handleGet(
      new Request("https://example.test/api?teamId=team_a"),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("Cache-Control"), "no-store");

    // 403 spoofed header rejected
    const spoofRes = await handleGet(
      new Request("https://example.test/api?teamId=team_a", {
        headers: { "x-tenant-id": "team_evil" },
      }),
      { service, authDeps },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("Cache-Control"), "no-store");

    // 201 create
    const createRes = await handlePost(
      new Request("https://example.test/api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          idempotencyKey: "http-idem-1",
          sectorTaxonomy: "SAAS",
          presentDocs: SECTOR_TAXONOMY_CHECKLISTS.SAAS,
        }),
      }),
      { service, authDeps },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("Cache-Control"), "no-store");
    const createdBody = (await createRes.json()) as {
      data: MaReadinessScoreRecord;
    };
    assert.equal(createdBody.data.status, "READY");

    // 200 list
    const listRes = await handleGet(
      new Request("https://example.test/api?teamId=team_a"),
      { service, authDeps },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("Cache-Control"), "no-store");

    // 409 version conflict on PATCH
    const conflictRes = await handlePatch(
      new Request("https://example.test/api", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          teamId: "team_a",
          expectedVersion: 5,
          status: "NEEDS_REMEDIATION",
        }),
      }),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("Cache-Control"), "no-store");

    // 200 PATCH
    const patchRes = await handlePatch(
      new Request("https://example.test/api", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          teamId: "team_a",
          expectedVersion: 1,
          status: "NEEDS_REMEDIATION",
        }),
      }),
      { service, authDeps },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("Cache-Control"), "no-store");

    // 200 DELETE
    const delRes = await handleDelete(
      new Request(
        `https://example.test/api?id=${createdBody.data.id}&teamId=team_a`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(delRes.status, 200);
    assert.equal(delRes.headers.get("Cache-Control"), "no-store");
  });
});
