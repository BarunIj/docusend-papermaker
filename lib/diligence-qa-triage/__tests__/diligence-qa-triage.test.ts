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
} from "@/app/api/v2/docusend_papermaker/diligence-qa-triage/handlers";
import { computeAuditChecksum, verifyAuditChecksum } from "../crypto";
import type {
  CreateRepoRecordInput,
  DiligenceQaTriageRepository,
  UpdateRepoRecordInput,
} from "../repository";
import { computeMedianSlaMetrics, DiligenceQaTriageService } from "../service";
import {
  DILIGENCE_QA_TRIAGE_EVENT_TYPE,
  DiligenceQaTriageError,
  type DiligenceQaTriageRecord,
  type ListDiligenceQaTriageFilter,
  type PageCoordinateCitation,
} from "../types";

const TEST_SECRET = "unit-test-signing-secret-r35-f41-0123456789";

const SAMPLE_CITATION: PageCoordinateCitation = {
  documentId: "doc-spa-01",
  pageNumber: 14,
  x: 72,
  y: 180,
  width: 410,
  height: 44,
  excerpt: "Net working capital target is set at $12,500,000.",
};

class InMemoryDiligenceQaTriageRepository implements DiligenceQaTriageRepository {
  private readonly rows = new Map<string, DiligenceQaTriageRecord>();
  private counter = 0;

  async findById(
    id: string,
    teamId: string,
  ): Promise<DiligenceQaTriageRecord | null> {
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return { ...row };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DiligenceQaTriageRecord | null> {
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return { ...row };
      }
    }
    return null;
  }

  async list(
    filter: ListDiligenceQaTriageFilter,
  ): Promise<DiligenceQaTriageRecord[]> {
    const results: DiligenceQaTriageRecord[] = [];
    for (const row of this.rows.values()) {
      if (row.teamId !== filter.teamId) continue;
      if (filter.bidderGroupId && row.bidderGroupId !== filter.bidderGroupId) {
        continue;
      }
      if (filter.status && row.status !== filter.status) continue;
      results.push({ ...row });
    }
    return results;
  }

  async create(input: CreateRepoRecordInput): Promise<DiligenceQaTriageRecord> {
    this.counter += 1;
    const now = new Date();
    const record: DiligenceQaTriageRecord = {
      id: `f41-${this.counter}`,
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      bidderGroupId: input.bidderGroupId,
      questionText: input.questionText,
      extractiveAnswer: input.extractiveAnswer,
      citationsJson: input.citationsJson,
      triageLatencyMins: input.triageLatencyMins,
      status: input.status,
      version: input.version,
      auditChecksum: input.auditChecksum,
      payloadJson: input.payloadJson,
      createdByUserId: input.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    return { ...record };
  }

  async updateWithVersion(
    id: string,
    teamId: string,
    expectedVersion: number,
    data: UpdateRepoRecordInput,
  ): Promise<DiligenceQaTriageRecord | null> {
    const existing = this.rows.get(id);
    if (
      !existing ||
      existing.teamId !== teamId ||
      existing.version !== expectedVersion
    ) {
      return null;
    }
    const updated: DiligenceQaTriageRecord = {
      ...existing,
      status: data.status ?? existing.status,
      extractiveAnswer: data.extractiveAnswer ?? existing.extractiveAnswer,
      citationsJson: data.citationsJson ?? existing.citationsJson,
      triageLatencyMins: data.triageLatencyMins ?? existing.triageLatencyMins,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      updatedAt: new Date(),
    };
    this.rows.set(id, updated);
    return { ...updated };
  }

  async delete(id: string, teamId: string): Promise<boolean> {
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    return this.rows.delete(id);
  }
}

function makeAuthDeps(overrides?: {
  userId?: string | null;
  role?: string;
  teamId?: string;
  status?: string;
  blockedAt?: Date | null;
}): Partial<AuthDependencies> {
  const userId = overrides?.userId === undefined ? "user-1" : overrides.userId;
  const role = overrides?.role ?? "ADMIN";
  const expectedTeamId = overrides?.teamId ?? "team-a";
  const status = overrides?.status ?? "ACTIVE";
  const blockedAt = overrides?.blockedAt ?? null;

  return {
    getSessionUserId: async () => userId,
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (uid, tid) => {
      if (!uid || tid !== expectedTeamId) return null;
      return { role, status, blockedAt };
    },
  };
}

describe("R35-F41 Diligence Q&A Auto-Triage & Citation Router", () => {
  it("computes and verifies HMAC-SHA256 audit checksums deterministically", () => {
    const payloadA = { b: 2, a: 1, nested: { y: true, x: "ok" } };
    const payloadB = { nested: { x: "ok", y: true }, a: 1, b: 2 };
    const checksumA = computeAuditChecksum(payloadA, TEST_SECRET);
    const checksumB = computeAuditChecksum(payloadB, TEST_SECRET);

    assert.equal(checksumA, checksumB);
    assert.equal(checksumA.length, 64);
    assert.equal(verifyAuditChecksum(payloadA, checksumA, TEST_SECRET), true);
    assert.equal(
      verifyAuditChecksum({ ...payloadA, a: 999 }, checksumA, TEST_SECRET),
      false,
    );
  });

  it("enforces strict extractive citation-only mode (400 CITATION_REQUIRED)", async () => {
    const service = new DiligenceQaTriageService({
      repository: new InMemoryDiligenceQaTriageRepository(),
      signingSecret: TEST_SECRET,
    });

    await assert.rejects(
      () =>
        service.create("user-1", {
          teamId: "team-a",
          idempotencyKey: "no-cit-1",
          bidderGroupId: "bidder-1",
          questionText: "What is the NWC target?",
          extractiveAnswer: "No citation supplied.",
          citations: [],
        }),
      (err: unknown) => {
        assert.ok(err instanceof DiligenceQaTriageError);
        assert.equal(err.httpStatus, 400);
        assert.equal(err.code, "CITATION_REQUIRED");
        return true;
      },
    );
  });

  it("supports idempotency deduplication, SLA check, optimistic locking, and tenant isolation", async () => {
    const repo = new InMemoryDiligenceQaTriageRepository();
    const service = new DiligenceQaTriageService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const first = await service.create("user-1", {
      teamId: "team-a",
      idempotencyKey: "idem-1",
      bidderGroupId: "bidder-1",
      questionText: "What is the NWC target?",
      extractiveAnswer: "$12,500,000 per Schedule 2.1.",
      citations: [SAMPLE_CITATION],
      triageLatencyMins: 18,
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.sla.withinSla, true);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, DILIGENCE_QA_TRIAGE_EVENT_TYPE);

    const dup = await service.create("user-1", {
      teamId: "team-a",
      idempotencyKey: "idem-1",
      bidderGroupId: "bidder-1",
      questionText: "What is the NWC target?",
      extractiveAnswer: "$12,500,000 per Schedule 2.1.",
      citations: [SAMPLE_CITATION],
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.record.id, first.record.id);

    const tenantBList = await service.list({ teamId: "team-b" });
    assert.equal(tenantBList.records.length, 0);

    const updated = await service.update({
      id: first.record.id,
      teamId: "team-a",
      expectedVersion: 1,
      status: "ESCALATED",
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "ESCALATED");

    await assert.rejects(
      () =>
        service.update({
          id: first.record.id,
          teamId: "team-a",
          expectedVersion: 1,
          status: "REJECTED",
        }),
      (err: unknown) => {
        assert.ok(err instanceof DiligenceQaTriageError);
        assert.equal(err.httpStatus, 409);
        assert.equal(err.code, "VERSION_CONFLICT");
        return true;
      },
    );

    const slaBreach = computeMedianSlaMetrics([
      { triageLatencyMins: 260 },
      { triageLatencyMins: 300 },
    ]);
    assert.equal(slaBreach.withinSla, false);
    assert.equal(slaBreach.medianLatencyMins, 280);
  });

  it("enforces token-bucket rate limit (429) and sliding-window circuit breaker (503)", async () => {
    const rateLimitedService = new DiligenceQaTriageService({
      repository: new InMemoryDiligenceQaTriageRepository(),
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.001),
      signingSecret: TEST_SECRET,
    });
    await rateLimitedService.list({ teamId: "team-a" });
    await assert.rejects(
      () => rateLimitedService.list({ teamId: "team-a" }),
      (err: unknown) => {
        assert.ok(err instanceof DiligenceQaTriageError);
        assert.equal(err.httpStatus, 429);
        assert.equal(err.code, "RATE_LIMIT_EXCEEDED");
        return true;
      },
    );

    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    for (let i = 0; i < 5; i += 1) {
      breaker.recordFailure("team-a");
    }
    const degradedService = new DiligenceQaTriageService({
      repository: new InMemoryDiligenceQaTriageRepository(),
      circuitBreaker: breaker,
      signingSecret: TEST_SECRET,
    });
    await assert.rejects(
      () => degradedService.list({ teamId: "team-a" }),
      (err: unknown) => {
        assert.ok(err instanceof DiligenceQaTriageError);
        assert.equal(err.httpStatus, 503);
        assert.equal(err.code, "CIRCUIT_BREAKER_OPEN");
        return true;
      },
    );
  });

  it("handles HTTP routes (200/201/400/401/403/409) with Cache-Control: no-store", async () => {
    const service = new DiligenceQaTriageService({
      repository: new InMemoryDiligenceQaTriageRepository(),
      signingSecret: TEST_SECRET,
    });
    const authDeps = makeAuthDeps({
      userId: "user-1",
      role: "ADMIN",
      teamId: "team-a",
    });

    // 401 unauthenticated
    const unauthRes = await handleGet(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/diligence-qa-triage?teamId=team-a",
      ),
      { service, authDeps: makeAuthDeps({ userId: null }) },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header
    const spoofRes = await handleGet(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/diligence-qa-triage?teamId=team-a",
        {
          headers: { "x-tenant-id": "team-a" },
        },
      ),
      { service, authDeps },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 400 missing citations
    const badCitRes = await handlePost(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/diligence-qa-triage",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-a",
            idempotencyKey: "k-bad",
            bidderGroupId: "bidder-1",
            questionText: "Any debt?",
            extractiveAnswer: "Unsupported claim.",
            citations: [],
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(badCitRes.status, 400);
    const badCitBody = (await badCitRes.json()) as { error: { code: string } };
    assert.equal(badCitBody.error.code, "CITATION_REQUIRED");

    // 201 create
    const createRes = await handlePost(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/diligence-qa-triage",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-a",
            idempotencyKey: "k-ok-1",
            bidderGroupId: "bidder-1",
            questionText: "What is the NWC target?",
            extractiveAnswer: "$12,500,000",
            citations: [SAMPLE_CITATION],
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      item: { id: string; version: number };
    };

    // 200 list
    const listRes = await handleGet(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/diligence-qa-triage?teamId=team-a",
      ),
      { service, authDeps },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    // 200 patch
    const patchRes = await handlePatch(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/diligence-qa-triage",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: createdBody.item.id,
            teamId: "team-a",
            expectedVersion: 1,
            status: "ESCALATED",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(patchRes.status, 200);

    // 409 stale version
    const conflictRes = await handlePatch(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/diligence-qa-triage",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: createdBody.item.id,
            teamId: "team-a",
            expectedVersion: 1,
            status: "REJECTED",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);

    // 200 delete
    const deleteRes = await handleDelete(
      new Request(
        `https://example.test/api/v2/docusend_papermaker/diligence-qa-triage?teamId=team-a&id=${encodeURIComponent(createdBody.item.id)}`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
