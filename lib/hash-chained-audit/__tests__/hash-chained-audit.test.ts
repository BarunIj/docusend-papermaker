import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/hash-chained-audit/handlers";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import {
  type CreateAuditEntryRepoData,
  GENESIS_PREVIOUS_HASH,
  HASH_CHAINED_AUDIT_EVENT_TYPE,
  HASH_CHAINED_AUDIT_FEATURE_ID,
  type HashChainedAuditEntryRecord,
  HashChainedAuditError,
  type HashChainedAuditRepository,
  HashChainedAuditService,
  type ListHashChainedAuditInput,
  type UpdateAuditEntryStatusRepoData,
  computeAuditChecksum,
  computeEntryHash,
  computeMerkleRoot,
  resolveAuditSigningSecret,
  verifyAuditChecksum,
  verifyHashChain,
} from "../index";

const TEST_SECRET = "test-signing-secret-r35-f58-minimum-32-chars";

class InMemoryHashChainedAuditRepository implements HashChainedAuditRepository {
  private readonly rows = new Map<string, HashChainedAuditEntryRecord>();
  private seq = 1;
  public shouldFail = false;

  private maybeFail() {
    if (this.shouldFail) {
      throw new Error("Simulated Prisma failure");
    }
  }

  async findById(
    id: string,
    teamId: string,
  ): Promise<HashChainedAuditEntryRecord | null> {
    this.maybeFail();
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return { ...row };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<HashChainedAuditEntryRecord | null> {
    this.maybeFail();
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return { ...row };
      }
    }
    return null;
  }

  async listByTeam(
    input: ListHashChainedAuditInput,
  ): Promise<HashChainedAuditEntryRecord[]> {
    this.maybeFail();
    return Array.from(this.rows.values())
      .filter((row) => {
        if (row.teamId !== input.teamId) return false;
        if (input.dataroomId && row.dataroomId !== input.dataroomId) {
          return false;
        }
        if (input.status && row.status !== input.status) return false;
        return true;
      })
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, input.limit ?? 100)
      .map((row) => ({ ...row }));
  }

  async listByDataroomChronological(
    teamId: string,
    dataroomId: string,
  ): Promise<HashChainedAuditEntryRecord[]> {
    this.maybeFail();
    return Array.from(this.rows.values())
      .filter((row) => row.teamId === teamId && row.dataroomId === dataroomId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((row) => ({ ...row }));
  }

  async create(
    data: CreateAuditEntryRepoData,
  ): Promise<HashChainedAuditEntryRecord> {
    this.maybeFail();
    const id = `audit_${this.seq++}`;
    const now = new Date(1_700_000_000_000 + this.seq * 1000);
    const record: HashChainedAuditEntryRecord = {
      id,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      dataroomId: data.dataroomId,
      previousHash: data.previousHash,
      entryHash: data.entryHash,
      merkleRoot: data.merkleRoot,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: { ...data.payloadJson },
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(id, record);
    return { ...record };
  }

  async updateStatusOptimistic(
    data: UpdateAuditEntryStatusRepoData,
  ): Promise<HashChainedAuditEntryRecord | null> {
    this.maybeFail();
    const row = this.rows.get(data.id);
    if (!row || row.teamId !== data.teamId) return null;
    if (row.version !== data.expectedVersion) return null;
    const updated: HashChainedAuditEntryRecord = {
      ...row,
      status: data.status,
      auditChecksum: data.auditChecksum,
      version: row.version + 1,
      updatedAt: new Date(row.updatedAt.getTime() + 1000),
    };
    this.rows.set(data.id, updated);
    return { ...updated };
  }

  async deleteById(id: string, teamId: string): Promise<boolean> {
    this.maybeFail();
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return false;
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

describe("R35-F58 Hash-Chained Audit Trail & Court Export", () => {
  it("computes SHA-256 hash chain, Merkle root, and detects tampering", () => {
    const firstHash = computeEntryHash({
      teamId: "team_a",
      dataroomId: "dr_1",
      previousHash: GENESIS_PREVIOUS_HASH,
      payloadJson: { event: "UPLOAD", docId: "d1" },
      createdByUserId: "user_1",
    });
    const firstMerkle = computeMerkleRoot([firstHash]);

    const secondHash = computeEntryHash({
      teamId: "team_a",
      dataroomId: "dr_1",
      previousHash: firstHash,
      payloadJson: { event: "SIGN", docId: "d1" },
      createdByUserId: "user_2",
    });
    const secondMerkle = computeMerkleRoot([firstHash, secondHash]);

    const validResult = verifyHashChain([
      {
        id: "e1",
        teamId: "team_a",
        dataroomId: "dr_1",
        previousHash: GENESIS_PREVIOUS_HASH,
        entryHash: firstHash,
        merkleRoot: firstMerkle,
        payloadJson: { event: "UPLOAD", docId: "d1" },
        createdByUserId: "user_1",
      },
      {
        id: "e2",
        teamId: "team_a",
        dataroomId: "dr_1",
        previousHash: firstHash,
        entryHash: secondHash,
        merkleRoot: secondMerkle,
        payloadJson: { event: "SIGN", docId: "d1" },
        createdByUserId: "user_2",
      },
    ]);

    assert.equal(validResult.valid, true);
    assert.equal(validResult.verifiabilityPercent, 100);
    assert.equal(validResult.computedMerkleRoot, secondMerkle);
    assert.equal(validResult.brokenAtIndex, null);

    // Tamper payload on second entry
    const tamperedResult = verifyHashChain([
      {
        id: "e1",
        teamId: "team_a",
        dataroomId: "dr_1",
        previousHash: GENESIS_PREVIOUS_HASH,
        entryHash: firstHash,
        merkleRoot: firstMerkle,
        payloadJson: { event: "UPLOAD", docId: "d1" },
        createdByUserId: "user_1",
      },
      {
        id: "e2",
        teamId: "team_a",
        dataroomId: "dr_1",
        previousHash: firstHash,
        entryHash: secondHash,
        merkleRoot: secondMerkle,
        payloadJson: { event: "TAMPERED", docId: "d1" },
        createdByUserId: "user_2",
      },
    ]);

    assert.equal(tamperedResult.valid, false);
    assert.equal(tamperedResult.brokenAtIndex, 1);
    assert.equal(tamperedResult.brokenEntryId, "e2");
    assert.ok(tamperedResult.reason?.includes("ENTRY_HASH_TAMPERED"));
  });

  it("signs and verifies HMAC-SHA256 checksums and fails closed without env secret", () => {
    const checksum = computeAuditChecksum({ a: 1, b: 2 }, TEST_SECRET);
    assert.equal(
      verifyAuditChecksum({ b: 2, a: 1 }, checksum, TEST_SECRET),
      true,
    );
    assert.equal(
      verifyAuditChecksum({ a: 1, b: 3 }, checksum, TEST_SECRET),
      false,
    );

    const saved = {
      HASH_CHAINED_AUDIT_SIGNING_SECRET:
        process.env.HASH_CHAINED_AUDIT_SIGNING_SECRET,
      DOCUSEND_SIGNING_SECRET: process.env.DOCUSEND_SIGNING_SECRET,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    };
    delete process.env.HASH_CHAINED_AUDIT_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(() => resolveAuditSigningSecret(), EnvConfigError);
    } finally {
      if (saved.HASH_CHAINED_AUDIT_SIGNING_SECRET !== undefined) {
        process.env.HASH_CHAINED_AUDIT_SIGNING_SECRET =
          saved.HASH_CHAINED_AUDIT_SIGNING_SECRET;
      }
      if (saved.DOCUSEND_SIGNING_SECRET !== undefined) {
        process.env.DOCUSEND_SIGNING_SECRET = saved.DOCUSEND_SIGNING_SECRET;
      }
      if (saved.NEXTAUTH_SECRET !== undefined) {
        process.env.NEXTAUTH_SECRET = saved.NEXTAUTH_SECRET;
      }
    }
  });

  it("enforces idempotency, optimistic locking 409, tenant isolation, rate limiting 429, and circuit breaker", async () => {
    const repo = new InMemoryHashChainedAuditRepository();
    let currentTime = 1_700_000_000_000;
    const service = new HashChainedAuditService({
      repository: repo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(10, 0.001),
      signingSecret: TEST_SECRET,
      now: () => currentTime,
    });

    const first = await service.createEntry({
      teamId: "team_a",
      idempotencyKey: "idem-1",
      dataroomId: "dr_1",
      payloadJson: { action: "CREATED" },
      createdByUserId: "user_1",
    });
    assert.equal(first.featureId, HASH_CHAINED_AUDIT_FEATURE_ID);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, HASH_CHAINED_AUDIT_EVENT_TYPE);
    assert.equal(first.idempotentReplay, false);

    // Idempotent replay
    const replay = await service.createEntry({
      teamId: "team_a",
      idempotencyKey: "idem-1",
      dataroomId: "dr_1",
      payloadJson: { action: "CREATED" },
      createdByUserId: "user_1",
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.data.id, first.data.id);

    // Tenant isolation
    const otherTeamList = await service.listEntries({ teamId: "team_b" });
    assert.equal(otherTeamList.entries.length, 0);

    // Optimistic locking conflict
    await assert.rejects(
      () =>
        service.updateEntryStatus({
          id: first.data.id,
          teamId: "team_a",
          expectedVersion: 99,
          status: "VERIFIED",
          actorUserId: "user_1",
        }),
      (err: unknown) =>
        err instanceof HashChainedAuditError && err.httpStatus === 409,
    );

    // Successful update increments version
    const updated = await service.updateEntryStatus({
      id: first.data.id,
      teamId: "team_a",
      expectedVersion: 1,
      status: "VERIFIED",
      actorUserId: "user_1",
    });
    assert.equal(updated.data.version, 2);
    assert.equal(updated.data.status, "VERIFIED");

    // Circuit breaker opens after 5 failures in 30s
    const cbRepo = new InMemoryHashChainedAuditRepository();
    cbRepo.shouldFail = true;
    const cbService = new HashChainedAuditService({
      repository: cbRepo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      signingSecret: TEST_SECRET,
      now: () => currentTime,
    });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() => cbService.listEntries({ teamId: "team_cb" }));
    }
    const degraded = await cbService.listEntries({ teamId: "team_cb" });
    assert.equal(degraded.degraded, true);

    // Rate limiting returns 429
    const rlService = new HashChainedAuditService({
      repository: new InMemoryHashChainedAuditRepository(),
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.001),
      signingSecret: TEST_SECRET,
      now: () => currentTime,
    });
    await rlService.listEntries({ teamId: "team_rl" });
    await assert.rejects(
      () => rlService.listEntries({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof HashChainedAuditError && err.httpStatus === 429,
    );
  });

  it("route handlers enforce auth, validation, Cache-Control: no-store, and HTTP status codes", async () => {
    const repo = new InMemoryHashChainedAuditRepository();
    const service = new HashChainedAuditService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const authDeps = makeAuthDeps();

    // 400 validation error
    const badReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/hash-chained-audit",
    );
    const badRes = await handleGet(badReq, { service, authDeps });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/hash-chained-audit?teamId=team_a",
    );
    const unauthRes = await handleGet(unauthReq, {
      service,
      authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/hash-chained-audit?teamId=team_a",
      { headers: { "x-tenant-id": "team_other" } },
    );
    const spoofRes = await handleGet(spoofReq, { service, authDeps });
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 201 create
    const postReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/hash-chained-audit",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          idempotencyKey: "req-1",
          dataroomId: "dr_100",
          payloadJson: { event: "EXPORT_REQUESTED" },
        }),
      },
    );
    const postRes = await handlePost(postReq, { service, authDeps });
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const createdBody = (await postRes.json()) as {
      data: { id: string; version: number };
    };

    // 200 list with court export bundle
    const getReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/hash-chained-audit?teamId=team_a&dataroomId=dr_100&export=true",
    );
    const getRes = await handleGet(getReq, { service, authDeps });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");
    const listBody = (await getRes.json()) as {
      entries: unknown[];
      exportBundle?: { bundleChecksum: string };
    };
    assert.equal(listBody.entries.length, 1);
    assert.ok(listBody.exportBundle?.bundleChecksum);

    // 409 optimistic lock conflict on PATCH
    const conflictReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/hash-chained-audit",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          teamId: "team_a",
          version: 99,
          status: "EXPORTED",
        }),
      },
    );
    const conflictRes = await handlePatch(conflictReq, { service, authDeps });
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 PATCH
    const patchReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/hash-chained-audit",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          teamId: "team_a",
          version: createdBody.data.version,
          status: "EXPORTED",
        }),
      },
    );
    const patchRes = await handlePatch(patchReq, { service, authDeps });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 200 DELETE
    const delReq = new Request(
      "https://example.com/api/v2/docusend_papermaker/hash-chained-audit",
      {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          teamId: "team_a",
        }),
      },
    );
    const delRes = await handleDelete(delReq, { service, authDeps });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.headers.get("cache-control"), "no-store");
  });
});
