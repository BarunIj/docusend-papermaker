import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDeletePreview,
  handleGetPreviews,
  handlePatchPreview,
  handlePostPreview,
} from "@/app/api/v2/docusend_papermaker/sandboxed-asset-previewer/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  computePreviewAuditChecksum,
  getPreviewSigningSecret,
  verifyPreviewAuditChecksum,
} from "../crypto";
import type {
  CreatePreviewRecordData,
  PreviewListFilters,
  SandboxedAssetPreviewRepository,
  UpdatePreviewRecordData,
} from "../repository";
import {
  planSandboxedPreview,
  SandboxedAssetPreviewService,
  type PreviewEventData,
} from "../service";
import {
  EVENT_TYPE,
  FEATURE_ID,
  LOAD_SLA_MS,
  MAX_ASSET_SIZE_BYTES,
  PreviewServiceError,
  type SandboxedAssetPreviewRecord,
} from "../types";

const TEST_SECRET = "test-signing-secret-r35-f62-minimum-32-chars";

class InMemoryPreviewRepository implements SandboxedAssetPreviewRepository {
  public readonly records = new Map<string, SandboxedAssetPreviewRecord>();
  private counter = 0;

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<SandboxedAssetPreviewRecord | null> {
    for (const rec of this.records.values()) {
      if (rec.teamId === teamId && rec.idempotencyKey === idempotencyKey) {
        return { ...rec };
      }
    }
    return null;
  }

  async findByIdForTeam(
    teamId: string,
    id: string,
  ): Promise<SandboxedAssetPreviewRecord | null> {
    const rec = this.records.get(id);
    if (!rec || rec.teamId !== teamId) return null;
    return { ...rec };
  }

  async listByTeam(
    teamId: string,
    filters?: PreviewListFilters,
  ): Promise<SandboxedAssetPreviewRecord[]> {
    const results: SandboxedAssetPreviewRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.teamId !== teamId) continue;
      if (filters?.assetId && rec.assetId !== filters.assetId) continue;
      if (filters?.status && rec.status !== filters.status) continue;
      if (filters?.assetKind && rec.assetKind !== filters.assetKind) continue;
      results.push({ ...rec });
    }
    return results;
  }

  async create(
    data: CreatePreviewRecordData,
  ): Promise<SandboxedAssetPreviewRecord> {
    const existing = await this.findByTeamAndIdempotencyKey(
      data.teamId,
      data.idempotencyKey,
    );
    if (existing) {
      throw new Error("Unique constraint violation: uq_f62_team_idempotency");
    }
    this.counter += 1;
    const now = new Date();
    const record: SandboxedAssetPreviewRecord = {
      id: `prev_${this.counter}`,
      ...data,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record };
  }

  async updateIfVersionMatches(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdatePreviewRecordData,
  ): Promise<SandboxedAssetPreviewRecord | null> {
    const rec = this.records.get(id);
    if (!rec || rec.teamId !== teamId || rec.version !== expectedVersion) {
      return null;
    }
    const updated: SandboxedAssetPreviewRecord = {
      ...rec,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      updatedAt: new Date(),
    };
    this.records.set(id, updated);
    return { ...updated };
  }

  async deleteForTeam(teamId: string, id: string): Promise<boolean> {
    const rec = this.records.get(id);
    if (!rec || rec.teamId !== teamId) return false;
    return this.records.delete(id);
  }
}

function makeAuthDeps(options?: {
  userId?: string | null;
  role?: string;
  status?: string;
  blockedAt?: Date | null;
}): Partial<AuthDependencies> {
  return {
    getSessionUserId: async () =>
      options && "userId" in options ? (options.userId ?? null) : "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (userId, teamId) => {
      if (!userId || !teamId) return null;
      return {
        role: options?.role ?? "ADMIN",
        status: options?.status ?? "ACTIVE",
        blockedAt: options?.blockedAt ?? null,
      };
    },
  };
}

describe("R35-F62 Sandboxed Asset Previewer", () => {
  it("plans small inline previews and <3s server-tiled previews up to 50MB with readOnlyWatermark=true", () => {
    const smallPlan = planSandboxedPreview("MESH_3D", 512 * 1024);
    assert.equal(smallPlan.readOnlyWatermark, true);
    assert.equal(smallPlan.zeroClone, true);
    assert.equal(smallPlan.tiled, false);
    assert.equal(smallPlan.initialStatus, "READY");
    assert.ok(smallPlan.estimatedLoadMs < LOAD_SLA_MS);

    for (const kind of ["CAD_STEP", "MESH_3D", "CODE_REPO"] as const) {
      const largePlan = planSandboxedPreview(kind, MAX_ASSET_SIZE_BYTES);
      assert.equal(largePlan.readOnlyWatermark, true);
      assert.equal(largePlan.zeroClone, true);
      assert.equal(largePlan.tiled, true);
      assert.equal(largePlan.initialStatus, "TILED");
      assert.ok(largePlan.tileCount >= 2);
      assert.ok(
        largePlan.estimatedLoadMs < LOAD_SLA_MS,
        `${kind} 50MB estimatedLoadMs (${largePlan.estimatedLoadMs}) must be < ${LOAD_SLA_MS}`,
      );
    }

    assert.throws(
      () => planSandboxedPreview("CODE_REPO", MAX_ASSET_SIZE_BYTES + 1),
      (err: unknown) =>
        err instanceof PreviewServiceError && err.httpStatus === 400,
    );
  });

  it("computes and verifies HMAC-SHA256 audit checksums and fails closed without secret env vars", () => {
    const input = {
      teamId: "team_a",
      idempotencyKey: "idem_1",
      assetId: "cad_100",
      assetKind: "CAD_STEP" as const,
      sizeBytes: 2_048,
      estimatedLoadMs: 420,
      readOnlyWatermark: true,
      status: "READY" as const,
      version: 1,
    };

    const hex = computePreviewAuditChecksum(input, TEST_SECRET);
    assert.equal(hex.length, 64);
    assert.equal(verifyPreviewAuditChecksum(input, hex, TEST_SECRET), true);
    assert.equal(
      verifyPreviewAuditChecksum(
        { ...input, status: "REVOKED" },
        hex,
        TEST_SECRET,
      ),
      false,
    );

    const savedA = process.env.SANDBOXED_PREVIEWER_SIGNING_SECRET;
    const savedB = process.env.DOCUSEND_SIGNING_SECRET;
    const savedC = process.env.NEXTAUTH_SECRET;
    delete process.env.SANDBOXED_PREVIEWER_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(() => getPreviewSigningSecret(), EnvConfigError);
    } finally {
      if (savedA !== undefined)
        process.env.SANDBOXED_PREVIEWER_SIGNING_SECRET = savedA;
      if (savedB !== undefined) process.env.DOCUSEND_SIGNING_SECRET = savedB;
      if (savedC !== undefined) process.env.NEXTAUTH_SECRET = savedC;
    }
  });

  it("enforces idempotency, optimistic locking (409), tenant isolation, rate limit (429), and circuit breaker (503)", async () => {
    const repo = new InMemoryPreviewRepository();
    const events: PreviewEventData[] = [];
    const service = new SandboxedAssetPreviewService({
      repository: repo,
      signingSecret: TEST_SECRET,
      onEvent: (event) => {
        assert.equal(event.specversion, "1.0");
        assert.equal(event.type, EVENT_TYPE);
        assert.equal(event.data.featureId, FEATURE_ID);
        events.push(event.data);
      },
    });

    const created = await service.createPreview({
      teamId: "team_a",
      idempotencyKey: "key-1",
      assetId: "repo-big",
      assetKind: "CODE_REPO",
      sizeBytes: MAX_ASSET_SIZE_BYTES,
      createdByUserId: "user_1",
    });
    assert.equal(created.idempotentReplay, false);
    assert.equal(created.record.status, "TILED");
    assert.equal(created.record.readOnlyWatermark, true);
    assert.ok(created.record.estimatedLoadMs < LOAD_SLA_MS);
    assert.equal(service.verifyRecordChecksum(created.record), true);

    const replay = await service.createPreview({
      teamId: "team_a",
      idempotencyKey: "key-1",
      assetId: "repo-big",
      assetKind: "CODE_REPO",
      sizeBytes: MAX_ASSET_SIZE_BYTES,
      createdByUserId: "user_1",
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, created.record.id);

    // Tenant isolation: team_b cannot read team_a's preview
    await assert.rejects(
      () => service.getPreviewById("team_b", created.record.id),
      (err: unknown) =>
        err instanceof PreviewServiceError && err.httpStatus === 404,
    );

    // Optimistic locking: update v1 -> v2 succeeds, stale v1 throws 409
    const updated = await service.updateStatus({
      teamId: "team_a",
      id: created.record.id,
      status: "REVOKED",
      expectedVersion: 1,
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "REVOKED");

    await assert.rejects(
      () =>
        service.updateStatus({
          teamId: "team_a",
          id: created.record.id,
          status: "READY",
          expectedVersion: 1,
        }),
      (err: unknown) =>
        err instanceof PreviewServiceError && err.httpStatus === 409,
    );

    assert.equal(events.length, 3);

    // Rate limiter 429
    const rateLimitedService = new SandboxedAssetPreviewService({
      repository: repo,
      signingSecret: TEST_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0),
    });
    await rateLimitedService.listPreviews("team_a");
    await assert.rejects(
      () => rateLimitedService.listPreviews("team_a"),
      (err: unknown) =>
        err instanceof PreviewServiceError && err.httpStatus === 429,
    );

    // Circuit breaker 5 fails / 30s -> 503
    const failingRepo: SandboxedAssetPreviewRepository = {
      findByTeamAndIdempotencyKey: async () => {
        throw new Error("db down");
      },
      findByIdForTeam: async () => {
        throw new Error("db down");
      },
      listByTeam: async () => {
        throw new Error("db down");
      },
      create: async () => {
        throw new Error("db down");
      },
      updateIfVersionMatches: async () => {
        throw new Error("db down");
      },
      deleteForTeam: async () => {
        throw new Error("db down");
      },
    };
    const breakerService = new SandboxedAssetPreviewService({
      repository: failingRepo,
      signingSecret: TEST_SECRET,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
    });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() => breakerService.listPreviews("team_a"));
    }
    await assert.rejects(
      () => breakerService.listPreviews("team_a"),
      (err: unknown) =>
        err instanceof PreviewServiceError && err.httpStatus === 503,
    );
  });

  it("handles HTTP routes with 200/201/400/401/403/409 and Cache-Control: no-store", async () => {
    const repo = new InMemoryPreviewRepository();
    const service = new SandboxedAssetPreviewService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const deps = { service, authDeps: makeAuthDeps({ role: "ADMIN" }) };

    // 400 validation error
    const badReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/sandboxed-asset-previewer",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ teamId: "team_a" }),
      },
    );
    const badRes = await handlePostPreview(badReq, deps);
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/sandboxed-asset-previewer?teamId=team_a",
      { method: "GET" },
    );
    const unauthRes = await handleGetPreviews(unauthReq, {
      service,
      authDeps: makeAuthDeps({ userId: null }),
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/sandboxed-asset-previewer?teamId=team_a",
      {
        method: "GET",
        headers: { "x-tenant-id": "team_other" },
      },
    );
    const spoofRes = await handleGetPreviews(spoofReq, deps);
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 201 create
    const createReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/sandboxed-asset-previewer",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          idempotencyKey: "http-key-1",
          assetId: "mesh-1",
          assetKind: "MESH_3D",
          sizeBytes: 12 * 1024 * 1024,
        }),
      },
    );
    const createRes = await handlePostPreview(createReq, deps);
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      preview: SandboxedAssetPreviewRecord;
      event: { type: string };
    };
    assert.equal(createdBody.preview.status, "TILED");
    assert.equal(createdBody.event.type, EVENT_TYPE);

    // 200 idempotent replay
    const replayRes = await handlePostPreview(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/sandboxed-asset-previewer",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "http-key-1",
            assetId: "mesh-1",
            assetKind: "MESH_3D",
            sizeBytes: 12 * 1024 * 1024,
          }),
        },
      ),
      deps,
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.headers.get("cache-control"), "no-store");

    // 200 list
    const listRes = await handleGetPreviews(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/sandboxed-asset-previewer?teamId=team_a",
        { method: "GET" },
      ),
      deps,
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    // 409 optimistic locking conflict
    const conflictRes = await handlePatchPreview(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/sandboxed-asset-previewer",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: createdBody.preview.id,
            status: "REVOKED",
            expectedVersion: 99,
          }),
        },
      ),
      deps,
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 403 insufficient role on delete
    const memberDeleteRes = await handleDeletePreview(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/sandboxed-asset-previewer?teamId=team_a&id=${createdBody.preview.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps: makeAuthDeps({ role: "MEMBER" }) },
    );
    assert.equal(memberDeleteRes.status, 403);
    assert.equal(memberDeleteRes.headers.get("cache-control"), "no-store");

    // 200 delete
    const deleteRes = await handleDeletePreview(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/sandboxed-asset-previewer?teamId=team_a&id=${createdBody.preview.id}`,
        { method: "DELETE" },
      ),
      deps,
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
