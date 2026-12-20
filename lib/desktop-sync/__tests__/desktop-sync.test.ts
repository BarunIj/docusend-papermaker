import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  handleDeleteDesktopSync,
  handleGetDesktopSync,
  handlePatchDesktopSync,
  handlePostDesktopSync,
} from "@/app/api/v2/docusend_papermaker/desktop-sync/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  canonicalizeDesktopSyncPayload,
  computeDesktopSyncChecksum,
  DESKTOP_SYNC_EVENT_TYPE,
  DESKTOP_SYNC_FEATURE_ID,
  DesktopSyncError,
  DesktopSyncService,
  reconcileDeltaOperations,
  resolveDesktopSyncSigningSecret,
  verifyDesktopSyncChecksum,
  type DesktopSyncRecord,
  type DesktopSyncRepository,
  type RepositoryCreateData,
  type RepositoryUpdateData,
} from "@/lib/desktop-sync";

const TEST_SECRET = "test-desktop-sync-signing-secret-0123456789abcdef";

class InMemoryDesktopSyncRepository implements DesktopSyncRepository {
  public readonly rows = new Map<string, DesktopSyncRecord>();
  public createCalls = 0;
  public updateCalls = 0;
  public deleteCalls = 0;
  public failNextWithError: Error | null = null;
  private counter = 0;

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DesktopSyncRecord | null> {
    if (this.failNextWithError) {
      const err = this.failNextWithError;
      this.failNextWithError = null;
      throw err;
    }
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
  ): Promise<DesktopSyncRecord | null> {
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return { ...row };
  }

  async listByTeam(options: {
    teamId: string;
    deviceId?: string;
    status?: DesktopSyncRecord["status"];
    limit?: number;
  }): Promise<DesktopSyncRecord[]> {
    if (this.failNextWithError) {
      const err = this.failNextWithError;
      this.failNextWithError = null;
      throw err;
    }
    const items = Array.from(this.rows.values()).filter((row) => {
      if (row.teamId !== options.teamId) return false;
      if (options.deviceId && row.deviceId !== options.deviceId) return false;
      if (options.status && row.status !== options.status) return false;
      return true;
    });
    return items.slice(0, options.limit ?? 50);
  }

  async create(data: RepositoryCreateData): Promise<DesktopSyncRecord> {
    this.createCalls += 1;
    this.counter += 1;
    const now = new Date();
    const record: DesktopSyncRecord = {
      id: `sync_${this.counter}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      deviceId: data.deviceId,
      lastSeq: data.lastSeq,
      pendingOpsJson: data.pendingOpsJson,
      airGappedMode: data.airGappedMode,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    return { ...record };
  }

  async updateWithVersion(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: RepositoryUpdateData,
  ): Promise<DesktopSyncRecord | null> {
    this.updateCalls += 1;
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return null;
    if (existing.version !== expectedVersion) return null;
    const updated: DesktopSyncRecord = {
      ...existing,
      lastSeq: data.lastSeq,
      pendingOpsJson: data.pendingOpsJson,
      airGappedMode: data.airGappedMode,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      updatedAt: new Date(),
    };
    this.rows.set(id, updated);
    return { ...updated };
  }

  async deleteById(
    teamId: string,
    id: string,
  ): Promise<DesktopSyncRecord | null> {
    this.deleteCalls += 1;
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return null;
    this.rows.delete(id);
    return { ...existing };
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

describe("R35-F39 Desktop Sync delta reconciliation & air-gapped mode", () => {
  it("applies contiguous out-of-order deltas deterministically", () => {
    const result = reconcileDeltaOperations({
      currentSeq: 2,
      pendingOps: [
        { opId: "op-4", seq: 4, type: "UPSERT", entityId: "doc-4" },
        { opId: "op-3", seq: 3, type: "UPSERT", entityId: "doc-3" },
        { opId: "op-2", seq: 2, type: "UPSERT", entityId: "doc-2" },
      ],
      airGappedMode: false,
    });

    assert.equal(result.hasConflict, false);
    assert.equal(result.nextLastSeq, 4);
    assert.equal(result.appliedOps.length, 2);
    assert.equal(result.remainingPendingOps.length, 0);
    assert.equal(result.status, "SYNCED");
  });

  it("retains operations beyond sequence gap as PENDING_RECONCILE", () => {
    const result = reconcileDeltaOperations({
      currentSeq: 1,
      pendingOps: [
        { opId: "op-2", seq: 2, type: "UPSERT", entityId: "doc-2" },
        { opId: "op-5", seq: 5, type: "DELETE", entityId: "doc-5" },
      ],
      airGappedMode: false,
    });

    assert.equal(result.hasConflict, false);
    assert.equal(result.nextLastSeq, 2);
    assert.equal(result.appliedOps.length, 1);
    assert.equal(result.remainingPendingOps.length, 1);
    assert.equal(result.remainingPendingOps[0].seq, 5);
    assert.equal(result.status, "PENDING_RECONCILE");
  });

  it("detects duplicate sequence conflicts with divergent opIds", () => {
    const result = reconcileDeltaOperations({
      currentSeq: 1,
      pendingOps: [
        { opId: "op-a", seq: 2, type: "UPSERT", entityId: "doc-a" },
        { opId: "op-b", seq: 2, type: "DELETE", entityId: "doc-b" },
      ],
      airGappedMode: false,
    });

    assert.equal(result.hasConflict, true);
    assert.equal(result.status, "CONFLICT");
    assert.equal(result.nextLastSeq, 1);
    assert.match(result.conflictReason ?? "", /Sequence conflict/i);
  });

  it("queues pending ops without advancing cursor in air-gapped mode", () => {
    const result = reconcileDeltaOperations({
      currentSeq: 3,
      pendingOps: [
        { opId: "op-4", seq: 4, type: "UPSERT", entityId: "doc-4" },
        { opId: "op-5", seq: 5, type: "CHECKPOINT", entityId: "ckpt-5" },
      ],
      airGappedMode: true,
    });

    assert.equal(result.hasConflict, false);
    assert.equal(result.nextLastSeq, 3);
    assert.equal(result.appliedOps.length, 0);
    assert.equal(result.remainingPendingOps.length, 2);
    assert.equal(result.status, "PENDING_RECONCILE");
  });
});

describe("R35-F39 Desktop Sync crypto", () => {
  it("computes and verifies deterministic HMAC-SHA256 checksums", () => {
    const canonicalA = canonicalizeDesktopSyncPayload({
      teamId: "team_1",
      idempotencyKey: "idem_1",
      deviceId: "dev_1",
      lastSeq: 5,
      pendingOps: [
        { opId: "op-2", seq: 2, type: "UPSERT", entityId: "doc-2" },
        { opId: "op-1", seq: 1, type: "UPSERT", entityId: "doc-1" },
      ],
      airGappedMode: false,
      status: "SYNCED",
      version: 1,
      payloadJson: { z: 1, a: 2 },
    });

    const canonicalB = canonicalizeDesktopSyncPayload({
      teamId: "team_1",
      idempotencyKey: "idem_1",
      deviceId: "dev_1",
      lastSeq: 5,
      pendingOps: [
        { opId: "op-1", seq: 1, type: "UPSERT", entityId: "doc-1" },
        { opId: "op-2", seq: 2, type: "UPSERT", entityId: "doc-2" },
      ],
      airGappedMode: false,
      status: "SYNCED",
      version: 1,
      payloadJson: { a: 2, z: 1 },
    });

    assert.equal(canonicalA, canonicalB);
    const sig = computeDesktopSyncChecksum(canonicalA, TEST_SECRET);
    assert.equal(sig.length, 64);
    assert.equal(verifyDesktopSyncChecksum(canonicalB, sig, TEST_SECRET), true);
    assert.equal(
      verifyDesktopSyncChecksum(canonicalB, "0".repeat(64), TEST_SECRET),
      false,
    );
  });

  it("throws EnvConfigError when signing secret env vars are absent", () => {
    assert.throws(
      () => resolveDesktopSyncSigningSecret(["NONEXISTENT_F39_SECRET_VAR"]),
      (err: unknown) => err instanceof EnvConfigError,
    );
  });
});

describe("R35-F39 DesktopSyncService resilience & repository interactions", () => {
  it("deduplicates idempotent creates and emits CloudEvents 1.0", async () => {
    const repo = new InMemoryDesktopSyncRepository();
    const service = new DesktopSyncService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const first = await service.createState(
      {
        teamId: "team_a",
        idempotencyKey: "idem_100",
        deviceId: "mac-01",
        lastSeq: 1,
        pendingOps: [
          { opId: "op-2", seq: 2, type: "UPSERT", entityId: "doc-2" },
        ],
        airGappedMode: false,
      },
      "user_1",
      "team_a",
    );

    assert.equal(first.deduplicated, false);
    assert.equal(first.record.lastSeq, 2);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, DESKTOP_SYNC_EVENT_TYPE);
    assert.equal(first.event.data.featureId, DESKTOP_SYNC_FEATURE_ID);
    assert.equal(repo.createCalls, 1);

    const second = await service.createState(
      {
        teamId: "team_a",
        idempotencyKey: "idem_100",
        deviceId: "mac-01",
        lastSeq: 1,
        pendingOps: [],
        airGappedMode: false,
      },
      "user_1",
      "team_a",
    );

    assert.equal(second.deduplicated, true);
    assert.equal(second.record.id, first.record.id);
    assert.equal(repo.createCalls, 1);
  });

  it("enforces optimistic locking (409) and tenant isolation (403)", async () => {
    const repo = new InMemoryDesktopSyncRepository();
    const service = new DesktopSyncService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const created = await service.createState(
      {
        teamId: "team_a",
        idempotencyKey: "idem_lock",
        deviceId: "win-01",
        lastSeq: 0,
        pendingOps: [],
        airGappedMode: false,
      },
      "user_1",
      "team_a",
    );

    await assert.rejects(
      () =>
        service.updateState(
          {
            teamId: "team_a",
            id: created.record.id,
            expectedVersion: 99,
            status: "DEGRADED",
          },
          "user_1",
          "team_a",
        ),
      (err: unknown) =>
        err instanceof DesktopSyncError && err.httpStatus === 409,
    );

    await assert.rejects(
      () => service.listStates({ teamId: "team_b" }, "team_a"),
      (err: unknown) =>
        err instanceof DesktopSyncError && err.httpStatus === 403,
    );
  });

  it("enforces token-bucket rate limit (429) and sliding-window circuit breaker (503)", async () => {
    const repo = new InMemoryDesktopSyncRepository();
    const rateLimiter = new TenantTokenBucketRateLimiter(1, 0.001);
    const limitedService = new DesktopSyncService({
      repository: repo,
      rateLimiter,
      signingSecret: TEST_SECRET,
    });

    await limitedService.listStates({ teamId: "team_rl" }, "team_rl");
    await assert.rejects(
      () => limitedService.listStates({ teamId: "team_rl" }, "team_rl"),
      (err: unknown) =>
        err instanceof DesktopSyncError && err.httpStatus === 429,
    );

    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const breakerService = new DesktopSyncService({
      repository: repo,
      circuitBreaker: breaker,
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      signingSecret: TEST_SECRET,
    });

    for (let i = 0; i < 5; i += 1) {
      repo.failNextWithError = new Error("Simulated transient DB failure");
      await assert.rejects(() =>
        breakerService.listStates({ teamId: "team_cb" }, "team_cb"),
      );
    }

    await assert.rejects(
      () => breakerService.listStates({ teamId: "team_cb" }, "team_cb"),
      (err: unknown) =>
        err instanceof DesktopSyncError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN",
    );
  });
});

describe("R35-F39 Route handlers (200/201/400/401/403/409 + Cache-Control)", () => {
  it("handles POST 201, GET 200, PATCH 200/409, DELETE 200, and sets Cache-Control: no-store", async () => {
    const repo = new InMemoryDesktopSyncRepository();
    const service = new DesktopSyncService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const authDeps = makeAuthDeps();

    const postRes = await handlePostDesktopSync(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/desktop-sync",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            idempotencyKey: "route_idem_1",
            deviceId: "linux-01",
            lastSeq: 0,
            pendingOps: [
              { opId: "op-1", seq: 1, type: "UPSERT", entityId: "doc-1" },
            ],
            airGappedMode: false,
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const postBody = (await postRes.json()) as {
      item: DesktopSyncRecord;
      event: { type: string };
    };
    assert.equal(postBody.item.lastSeq, 1);
    assert.equal(postBody.event.type, DESKTOP_SYNC_EVENT_TYPE);

    const getRes = await handleGetDesktopSync(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/desktop-sync?teamId=team_1",
      ),
      { service, authDeps },
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");
    const getBody = (await getRes.json()) as { count: number };
    assert.equal(getBody.count, 1);

    const conflictRes = await handlePatchDesktopSync(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/desktop-sync",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            id: postBody.item.id,
            expectedVersion: 42,
            status: "DEGRADED",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    const patchRes = await handlePatchDesktopSync(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/desktop-sync",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            id: postBody.item.id,
            expectedVersion: 1,
            status: "DEGRADED",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    const deleteRes = await handleDeleteDesktopSync(
      new Request(
        `https://example.test/api/v2/docusend_papermaker/desktop-sync?teamId=team_1&id=${postBody.item.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });

  it("returns 400 on missing teamId, 401 when unauthenticated, and 403 on spoofed headers", async () => {
    const repo = new InMemoryDesktopSyncRepository();
    const service = new DesktopSyncService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const missingTeam = await handleGetDesktopSync(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/desktop-sync",
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(missingTeam.status, 400);
    assert.equal(missingTeam.headers.get("cache-control"), "no-store");

    const unauth = await handleGetDesktopSync(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/desktop-sync?teamId=team_1",
      ),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("cache-control"), "no-store");

    const spoofed = await handleGetDesktopSync(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/desktop-sync?teamId=team_1",
        { headers: { "x-tenant-id": "team_evil" } },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(spoofed.status, 403);
    assert.equal(spoofed.headers.get("cache-control"), "no-store");
  });
});
