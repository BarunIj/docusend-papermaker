import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/dual-custody-release/handlers";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import {
  computeDualCustodyAuditChecksum,
  verifyDualCustodyAuditChecksum,
} from "../crypto";
import type {
  DualCustodyReleaseRepository,
  RepositoryCreateParams,
  RepositoryListParams,
  RepositoryUpdateParams,
} from "../repository";
import {
  DualCustodyReleaseService,
  DualCustodyServiceError,
  getDistinctValidApprovers,
} from "../service";
import {
  DUAL_CUSTODY_RELEASE_EVENT_TYPE,
  type DualCustodyReleaseRecord,
} from "../types";

const TEST_SECRET = "test-signing-secret-at-least-32-chars-long";

class InMemoryDualCustodyRepository implements DualCustodyReleaseRepository {
  public readonly records = new Map<string, DualCustodyReleaseRecord>();
  public createCalls = 0;
  public updateCalls = 0;
  public deleteCalls = 0;
  public listCalls = 0;
  private seq = 1;

  async findById(
    id: string,
    teamId: string,
  ): Promise<DualCustodyReleaseRecord | null> {
    const rec = this.records.get(id);
    if (!rec || rec.teamId !== teamId) return null;
    return { ...rec, approvalsJson: [...rec.approvalsJson] };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DualCustodyReleaseRecord | null> {
    for (const rec of this.records.values()) {
      if (rec.teamId === teamId && rec.idempotencyKey === idempotencyKey) {
        return { ...rec, approvalsJson: [...rec.approvalsJson] };
      }
    }
    return null;
  }

  async list(
    params: RepositoryListParams,
  ): Promise<DualCustodyReleaseRecord[]> {
    this.listCalls += 1;
    return Array.from(this.records.values())
      .filter((r) => r.teamId === params.teamId)
      .filter((r) => (params.folderId ? r.folderId === params.folderId : true))
      .filter((r) => (params.status ? r.status === params.status : true))
      .slice(0, params.limit);
  }

  async create(
    params: RepositoryCreateParams,
  ): Promise<DualCustodyReleaseRecord> {
    this.createCalls += 1;
    const now = new Date();
    const record: DualCustodyReleaseRecord = {
      id: `rel_${this.seq++}`,
      teamId: params.teamId,
      idempotencyKey: params.idempotencyKey,
      folderId: params.folderId,
      requiredQuorum: params.requiredQuorum,
      approvalsJson: [...params.approvalsJson],
      status: params.status,
      version: params.version,
      auditChecksum: params.auditChecksum,
      payloadJson: { ...params.payloadJson },
      createdByUserId: params.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record, approvalsJson: [...record.approvalsJson] };
  }

  async updateWithVersion(
    params: RepositoryUpdateParams,
  ): Promise<DualCustodyReleaseRecord | null> {
    this.updateCalls += 1;
    const existing = this.records.get(params.id);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: DualCustodyReleaseRecord = {
      ...existing,
      approvalsJson: [...params.approvalsJson],
      status: params.status,
      version: params.version,
      auditChecksum: params.auditChecksum,
      payloadJson: { ...params.payloadJson },
      updatedAt: new Date(),
    };
    this.records.set(updated.id, updated);
    return { ...updated, approvalsJson: [...updated.approvalsJson] };
  }

  async delete(id: string, teamId: string): Promise<boolean> {
    this.deleteCalls += 1;
    const existing = this.records.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    return this.records.delete(id);
  }
}

function makeAuthDeps(overrides?: {
  userId?: string | null;
  role?: string;
  teamId?: string;
}): AuthDependencies {
  const userId =
    overrides?.userId === undefined ? "user_creator" : overrides.userId;
  const role = overrides?.role ?? "MANAGER";
  const teamId = overrides?.teamId ?? "team_alpha";
  return {
    async getSessionUserId() {
      return userId;
    },
    async findRestrictedToken() {
      if (!userId) return null;
      return {
        teamId,
        userId,
        subjectType: "user",
        mode: "live",
        scopes: "apis.all",
        expires: null,
      };
    },
    async findUserTeamMembership(uid, tid) {
      if (!userId || uid !== userId || tid !== teamId) return null;
      return {
        role,
        status: "ACTIVE",
        blockedAt: null,
      };
    },
  };
}

describe("R35-F59 Dual-Custody Two-Key Release Approval", () => {
  it("computes and verifies HMAC-SHA256 audit checksums and rejects missing secret", () => {
    const payload = {
      teamId: "team_alpha",
      idempotencyKey: "idem-1",
      folderId: "folder-1",
      requiredQuorum: 2,
      approvalsJson: [],
      status: "PENDING" as const,
      version: 1,
      payloadJson: { docCount: 3, batch: "q4" },
      createdByUserId: "user_creator",
    };

    const checksum = computeDualCustodyAuditChecksum(payload, TEST_SECRET);
    assert.match(checksum, /^[0-9a-f]{64}$/);
    assert.equal(
      verifyDualCustodyAuditChecksum(payload, checksum, TEST_SECRET),
      true,
    );
    assert.equal(
      verifyDualCustodyAuditChecksum(
        { ...payload, status: "RELEASED" },
        checksum,
        TEST_SECRET,
      ),
      false,
    );

    const prevEnv = {
      DOCUSEND_SIGNING_SECRET: process.env.DOCUSEND_SIGNING_SECRET,
      SIGNET_HMAC_SECRET: process.env.SIGNET_HMAC_SECRET,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    };
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.SIGNET_HMAC_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(
        () => computeDualCustodyAuditChecksum(payload),
        EnvConfigError,
      );
    } finally {
      process.env.DOCUSEND_SIGNING_SECRET = prevEnv.DOCUSEND_SIGNING_SECRET;
      process.env.SIGNET_HMAC_SECRET = prevEnv.SIGNET_HMAC_SECRET;
      process.env.NEXTAUTH_SECRET = prevEnv.NEXTAUTH_SECRET;
    }
  });

  it("enforces M-of-N quorum, blocks self-approval, and deduplicates approver IDs", async () => {
    const repo = new InMemoryDualCustodyRepository();
    const service = new DualCustodyReleaseService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const created = await service.create(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem-quorum-1",
        folderId: "folder-9",
        requiredQuorum: 2,
      },
      { userId: "user_creator", teamId: "team_alpha" },
    );

    assert.equal(created.deduplicated, false);
    assert.equal(created.record.status, "PENDING");
    assert.equal(created.event.specversion, "1.0");
    assert.equal(created.event.type, DUAL_CUSTODY_RELEASE_EVENT_TYPE);
    assert.equal(repo.createCalls, 1);

    // Self-approval MUST be rejected
    await assert.rejects(
      () =>
        service.update(
          {
            id: created.record.id,
            teamId: "team_alpha",
            expectedVersion: 1,
            decision: "APPROVE",
          },
          { userId: "user_creator", teamId: "team_alpha" },
        ),
      (err: unknown) =>
        err instanceof DualCustodyServiceError &&
        err.httpStatus === 403 &&
        err.code === "SELF_APPROVAL_FORBIDDEN",
    );

    // Direct RELEASED without quorum MUST fail with 409
    await assert.rejects(
      () =>
        service.update(
          {
            id: created.record.id,
            teamId: "team_alpha",
            expectedVersion: 1,
            status: "RELEASED",
          },
          { userId: "approver_1", teamId: "team_alpha" },
        ),
      (err: unknown) =>
        err instanceof DualCustodyServiceError &&
        err.httpStatus === 409 &&
        err.code === "QUORUM_NOT_MET",
    );

    // First distinct approver
    const step1 = await service.update(
      {
        id: created.record.id,
        teamId: "team_alpha",
        expectedVersion: 1,
        decision: "APPROVE",
      },
      { userId: "approver_1", teamId: "team_alpha" },
    );
    assert.equal(step1.record.status, "PENDING");
    assert.equal(step1.record.version, 2);

    // Duplicate approval by approver_1 MUST be deduplicated (still PENDING)
    const step1Dup = await service.update(
      {
        id: created.record.id,
        teamId: "team_alpha",
        expectedVersion: 2,
        decision: "APPROVE",
      },
      { userId: "approver_1", teamId: "team_alpha" },
    );
    assert.equal(step1Dup.record.status, "PENDING");
    assert.equal(step1Dup.record.approvalsJson.length, 1);
    assert.deepEqual(
      getDistinctValidApprovers(step1Dup.record.approvalsJson, "user_creator"),
      ["approver_1"],
    );

    // Second distinct approver meets quorum=2 -> RELEASED
    const step2 = await service.update(
      {
        id: created.record.id,
        teamId: "team_alpha",
        expectedVersion: 3,
        decision: "APPROVE",
      },
      { userId: "approver_2", teamId: "team_alpha" },
    );
    assert.equal(step2.record.status, "RELEASED");
    assert.equal(step2.event.data.distinctValidApproverCount, 2);
  });

  it("enforces idempotency, tenant isolation, optimistic locking 409, rate limit 429, and circuit breaker 503", async () => {
    const repo = new InMemoryDualCustodyRepository();
    const service = new DualCustodyReleaseService({
      repository: repo,
      signingSecret: TEST_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(20, 0.001),
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
    });

    const first = await service.create(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem-dup",
        folderId: "f1",
      },
      { userId: "u1", teamId: "team_alpha" },
    );
    const replay = await service.create(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem-dup",
        folderId: "f1",
      },
      { userId: "u1", teamId: "team_alpha" },
    );
    assert.equal(replay.deduplicated, true);
    assert.equal(replay.record.id, first.record.id);
    assert.equal(repo.createCalls, 1);

    // Tenant isolation
    await assert.rejects(
      () => service.list({ teamId: "team_beta" }, "team_alpha"),
      (err: unknown) =>
        err instanceof DualCustodyServiceError && err.httpStatus === 403,
    );

    // Optimistic locking conflict 409
    await assert.rejects(
      () =>
        service.update(
          {
            id: first.record.id,
            teamId: "team_alpha",
            expectedVersion: 99,
            status: "ESCALATED",
          },
          { userId: "u2", teamId: "team_alpha" },
        ),
      (err: unknown) =>
        err instanceof DualCustodyServiceError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );

    // Rate limiting 429
    const tightLimiterService = new DualCustodyReleaseService({
      repository: repo,
      signingSecret: TEST_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.001),
    });
    await tightLimiterService.list({ teamId: "team_alpha" }, "team_alpha");
    await assert.rejects(
      () => tightLimiterService.list({ teamId: "team_alpha" }, "team_alpha"),
      (err: unknown) =>
        err instanceof DualCustodyServiceError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMITED",
    );

    // Circuit breaker opens after 5 failures in 30s
    const failingRepo: DualCustodyReleaseRepository = {
      async findById() {
        throw new Error("DB down");
      },
      async findByIdempotencyKey() {
        throw new Error("DB down");
      },
      async list() {
        throw new Error("DB down");
      },
      async create() {
        throw new Error("DB down");
      },
      async updateWithVersion() {
        throw new Error("DB down");
      },
      async delete() {
        throw new Error("DB down");
      },
    };
    const cbService = new DualCustodyReleaseService({
      repository: failingRepo,
      signingSecret: TEST_SECRET,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
    });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(
        () => cbService.list({ teamId: "team_cb" }, "team_cb"),
        /DB down/,
      );
    }
    await assert.rejects(
      () => cbService.list({ teamId: "team_cb" }, "team_cb"),
      (err: unknown) =>
        err instanceof DualCustodyServiceError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN",
    );
  });

  it("handles route requests with 200/201/400/401/403/409 and Cache-Control: no-store", async () => {
    const repo = new InMemoryDualCustodyRepository();
    const service = new DualCustodyReleaseService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const baseUrl =
      "https://example.test/api/v2/docusend_papermaker/dual-custody-release";

    // 400 validation error
    const badReq = new Request(`${baseUrl}?teamId=`, { method: "GET" });
    const badRes = await handleGet(badReq, {
      service,
      authDeps: makeAuthDeps(),
    });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthReq = new Request(`${baseUrl}?teamId=team_alpha`, {
      method: "GET",
    });
    const unauthRes = await handleGet(unauthReq, {
      service,
      authDeps: makeAuthDeps({ userId: null }),
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofReq = new Request(`${baseUrl}?teamId=team_alpha`, {
      method: "GET",
      headers: { "x-tenant-id": "team_alpha" },
    });
    const spoofRes = await handleGet(spoofReq, {
      service,
      authDeps: makeAuthDeps(),
    });
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 201 create
    const postReq = new Request(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        teamId: "team_alpha",
        idempotencyKey: "http-idem-1",
        folderId: "folder-http",
        requiredQuorum: 2,
      }),
    });
    const postRes = await handlePost(postReq, {
      service,
      authDeps: makeAuthDeps({ userId: "user_creator", role: "MANAGER" }),
    });
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const postBody = (await postRes.json()) as {
      data: DualCustodyReleaseRecord;
      event: { type: string };
    };
    assert.equal(postBody.event.type, DUAL_CUSTODY_RELEASE_EVENT_TYPE);

    // 200 list
    const getRes = await handleGet(
      new Request(`${baseUrl}?teamId=team_alpha`, { method: "GET" }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");

    // 409 version conflict on PATCH
    const conflictRes = await handlePatch(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: postBody.data.id,
          teamId: "team_alpha",
          expectedVersion: 5,
          status: "ESCALATED",
        }),
      }),
      { service, authDeps: makeAuthDeps({ userId: "approver_1" }) },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 PATCH valid approval by distinct approver
    const patchRes = await handlePatch(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: postBody.data.id,
          teamId: "team_alpha",
          expectedVersion: 1,
          decision: "APPROVE",
        }),
      }),
      { service, authDeps: makeAuthDeps({ userId: "approver_1" }) },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 403 DELETE by MEMBER
    const forbidDelRes = await handleDelete(
      new Request(baseUrl, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: postBody.data.id, teamId: "team_alpha" }),
      }),
      {
        service,
        authDeps: makeAuthDeps({ userId: "approver_1", role: "MEMBER" }),
      },
    );
    assert.equal(forbidDelRes.status, 403);
    assert.equal(forbidDelRes.headers.get("cache-control"), "no-store");

    // 200 DELETE by ADMIN
    const delRes = await handleDelete(
      new Request(baseUrl, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: postBody.data.id, teamId: "team_alpha" }),
      }),
      { service, authDeps: makeAuthDeps({ userId: "admin_1", role: "ADMIN" }) },
    );
    assert.equal(delRes.status, 200);
    assert.equal(delRes.headers.get("cache-control"), "no-store");
  });
});
