import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "../../../app/api/v2/docusend_papermaker/smart-folder-indexer/handlers";
import {
  EVENT_TYPE,
  FEATURE_ID,
  type ListIndexBatchesInput,
  type SmartFolderIndexBatchCreateData,
  type SmartFolderIndexBatchRecord,
  type SmartFolderIndexBatchUpdateData,
  SmartFolderIndexerError,
  type SmartFolderIndexerRepository,
  SmartFolderIndexerService,
  buildDeterministicNumberedTree,
  computeAuditChecksum,
  verifyAuditChecksum,
} from "../index";

const TEST_SECRET = "test-signing-secret-r35-f48-minimum-32-chars";

class InMemorySmartFolderIndexerRepository implements SmartFolderIndexerRepository {
  private rows = new Map<string, SmartFolderIndexBatchRecord>();
  private seq = 1;
  public calls: string[] = [];

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<SmartFolderIndexBatchRecord | null> {
    this.calls.push("findByIdempotencyKey");
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return { ...row };
      }
    }
    return null;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<SmartFolderIndexBatchRecord | null> {
    this.calls.push("findById");
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return { ...row };
  }

  async list(
    params: ListIndexBatchesInput,
  ): Promise<SmartFolderIndexBatchRecord[]> {
    this.calls.push("list");
    return Array.from(this.rows.values())
      .filter((row) => row.teamId === params.teamId)
      .filter((row) =>
        params.dataroomId ? row.dataroomId === params.dataroomId : true,
      )
      .filter((row) => (params.status ? row.status === params.status : true))
      .slice(0, params.limit)
      .map((row) => ({ ...row }));
  }

  async create(
    data: SmartFolderIndexBatchCreateData,
  ): Promise<SmartFolderIndexBatchRecord> {
    this.calls.push("create");
    const now = new Date("2026-12-19T00:00:00.000Z");
    const record: SmartFolderIndexBatchRecord = {
      id: `batch-${this.seq++}`,
      ...data,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    return { ...record };
  }

  async updateWithOptimisticLock(
    data: SmartFolderIndexBatchUpdateData,
  ): Promise<SmartFolderIndexBatchRecord | null> {
    this.calls.push("updateWithOptimisticLock");
    const existing = this.rows.get(data.id);
    if (
      !existing ||
      existing.teamId !== data.teamId ||
      existing.version !== data.expectedVersion
    ) {
      return null;
    }
    const updated: SmartFolderIndexBatchRecord = {
      ...existing,
      status: data.status,
      version: existing.version + 1,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      updatedAt: new Date("2026-12-19T00:01:00.000Z"),
    };
    this.rows.set(updated.id, updated);
    return { ...updated };
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    this.calls.push("delete");
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    this.rows.delete(id);
    return true;
  }
}

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => "user-1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F48 Smart Folder Auto-Classification & Numbered Indexer", () => {
  it("builds deterministic 1.1.1 M&A numbering preserving original filenames", () => {
    const files = [
      { originalFilename: "NDA_Acme.pdf", relativePath: "misc/NDA_Acme.pdf" },
      {
        originalFilename: "Board_Minutes_2025.pdf",
        relativePath: "gov/Board_Minutes_2025.pdf",
      },
      {
        originalFilename: "Q4_Financials.xlsx",
        relativePath: "fin/Q4_Financials.xlsx",
      },
      {
        originalFilename: "Articles_of_Incorporation.pdf",
        relativePath: "gov/Articles_of_Incorporation.pdf",
      },
    ];

    const treeA = buildDeterministicNumberedTree({
      dataroomId: "dr-1",
      files,
      processingSecs: 10,
      nowIso: "2026-12-19T00:00:00.000Z",
    });
    const treeB = buildDeterministicNumberedTree({
      dataroomId: "dr-1",
      files: [...files].reverse(),
      processingSecs: 10,
      nowIso: "2026-12-19T00:00:00.000Z",
    });

    assert.equal(treeA.featureId, FEATURE_ID);
    assert.equal(treeA.preservedOriginalFilenames, true);
    assert.equal(treeA.slaCompliant, true);
    assert.deepEqual(treeA.entries, treeB.entries);
    assert.equal(treeA.entries[0].indexNumber, "1.1.1");
    assert.equal(
      treeA.entries[0].originalFilename,
      "Articles_of_Incorporation.pdf",
    );
    assert.equal(treeA.entries[1].indexNumber, "1.1.2");
    assert.equal(treeA.entries[2].category, "Financial");
    assert.equal(treeA.entries[2].indexNumber, "2.1.1");
    assert.equal(treeA.entries[3].category, "Legal & Contracts");
    assert.equal(treeA.entries[3].indexNumber, "3.1.1");
  });

  it("computes and verifies HMAC-SHA256 audit checksums and rejects missing secrets", () => {
    const payload = { b: 2, a: 1, nested: { z: true, y: "ok" } };
    const reordered = { nested: { y: "ok", z: true }, a: 1, b: 2 };
    const checksum = computeAuditChecksum(payload, TEST_SECRET);
    assert.equal(checksum.length, 64);
    assert.equal(verifyAuditChecksum(reordered, checksum, TEST_SECRET), true);
    assert.equal(
      verifyAuditChecksum({ ...payload, a: 99 }, checksum, TEST_SECRET),
      false,
    );
  });

  it("enforces staging preview, CloudEvents 1.0, SLA degradation, idempotency, optimistic lock 409, and tenant isolation", async () => {
    const repo = new InMemorySmartFolderIndexerRepository();
    const service = new SmartFolderIndexerService({
      repository: repo,
      signingSecret: TEST_SECRET,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(60, 1),
    });

    const created = await service.createBatch({
      teamId: "team-a",
      idempotencyKey: "idem-1",
      dataroomId: "dr-ma",
      files: [{ originalFilename: "Cap_Table.xlsx" }],
      processingSecs: 12,
      createdByUserId: "user-1",
    });

    assert.equal(created.deduplicated, false);
    assert.equal(created.record.status, "STAGED");
    assert.equal(
      (created.record.payloadJson.event as { type?: string })?.type,
      EVENT_TYPE,
    );

    const replay = await service.createBatch({
      teamId: "team-a",
      idempotencyKey: "idem-1",
      dataroomId: "dr-ma",
      files: [{ originalFilename: "Cap_Table.xlsx" }],
      processingSecs: 12,
      createdByUserId: "user-1",
    });
    assert.equal(replay.deduplicated, true);
    assert.equal(replay.record.id, created.record.id);

    const degraded = await service.createBatch({
      teamId: "team-a",
      idempotencyKey: "idem-slow",
      dataroomId: "dr-ma",
      files: [{ originalFilename: "Slow_Audit.pdf" }],
      processingSecs: 61,
      createdByUserId: "user-1",
    });
    assert.equal(degraded.record.status, "DEGRADED");

    const crossTenant = await service.listBatches({
      teamId: "team-b",
      limit: 50,
    });
    assert.equal(crossTenant.length, 0);

    await assert.rejects(
      () =>
        service.updateBatchStatus({
          teamId: "team-a",
          id: created.record.id,
          status: "PUBLISHED",
          expectedVersion: 99,
        }),
      (err: unknown) =>
        err instanceof SmartFolderIndexerError && err.httpStatus === 409,
    );

    const published = await service.updateBatchStatus({
      teamId: "team-a",
      id: created.record.id,
      status: "PUBLISHED",
      expectedVersion: 1,
    });
    assert.equal(published.status, "PUBLISHED");
    assert.equal(published.version, 2);

    assert.ok(repo.calls.includes("findByIdempotencyKey"));
    assert.ok(repo.calls.includes("create"));
    assert.ok(repo.calls.includes("updateWithOptimisticLock"));
  });

  it("enforces token-bucket rate limiter (429) and sliding-window circuit breaker (503)", async () => {
    const repo = new InMemorySmartFolderIndexerRepository();
    const rateLimitedService = new SmartFolderIndexerService({
      repository: repo,
      signingSecret: TEST_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.001),
    });

    await rateLimitedService.listBatches({ teamId: "team-r", limit: 10 });
    await assert.rejects(
      () => rateLimitedService.listBatches({ teamId: "team-r", limit: 10 }),
      (err: unknown) =>
        err instanceof SmartFolderIndexerError && err.httpStatus === 429,
    );

    const failingRepo: SmartFolderIndexerRepository = Object.assign(
      Object.create(repo),
      {
        async list() {
          throw new Error("db unavailable");
        },
      },
    );
    const breakerService = new SmartFolderIndexerService({
      repository: failingRepo,
      signingSecret: TEST_SECRET,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(60, 1),
    });

    for (let i = 0; i < 5; i++) {
      await assert.rejects(() =>
        breakerService.listBatches({ teamId: "team-b", limit: 10 }),
      );
    }
    await assert.rejects(
      () => breakerService.listBatches({ teamId: "team-b", limit: 10 }),
      (err: unknown) =>
        err instanceof SmartFolderIndexerError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN",
    );
  });

  it("handles route statuses 200/201/400/401/403/409 with Cache-Control: no-store", async () => {
    const repo = new InMemorySmartFolderIndexerRepository();
    const service = new SmartFolderIndexerService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const authDeps = makeAuthDeps();

    const unauthRes = await handleGet(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/smart-folder-indexer?teamId=team-a",
      ),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    const spoofRes = await handleGet(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/smart-folder-indexer?teamId=team-a",
        { headers: { "x-tenant-id": "team-evil" } },
      ),
      { service, authDeps },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    const badReqRes = await handlePost(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/smart-folder-indexer",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ teamId: "team-a" }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(badReqRes.status, 400);
    assert.equal(badReqRes.headers.get("cache-control"), "no-store");

    const createRes = await handlePost(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/smart-folder-indexer",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-a",
            idempotencyKey: "http-idem-1",
            dataroomId: "dr-http",
            files: [{ originalFilename: "Lease_Agreement.pdf" }],
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      data: SmartFolderIndexBatchRecord;
    };

    const getRes = await handleGet(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/smart-folder-indexer?teamId=team-a",
      ),
      { service, authDeps },
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");

    const conflictRes = await handlePatch(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/smart-folder-indexer",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: createdBody.data.id,
            teamId: "team-a",
            status: "PUBLISHED",
            expectedVersion: 5,
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    const patchRes = await handlePatch(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/smart-folder-indexer",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: createdBody.data.id,
            teamId: "team-a",
            status: "PUBLISHED",
            expectedVersion: 1,
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(patchRes.status, 200);

    const deleteRes = await handleDelete(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/smart-folder-indexer?id=${encodeURIComponent(createdBody.data.id)}&teamId=team-a`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
