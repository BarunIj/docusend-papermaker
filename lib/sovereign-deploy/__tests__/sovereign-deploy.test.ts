import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/sovereign-deploy/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  computeAuditChecksum,
  computeBundleSha256,
  verifyAuditChecksum,
} from "@/lib/sovereign-deploy/crypto";
import type {
  CreateDeploymentReleaseRecordData,
  SovereignDeployRepository,
  UpdateDeploymentReleaseRecordData,
} from "@/lib/sovereign-deploy/repository";
import { SovereignDeployService } from "@/lib/sovereign-deploy/service";
import {
  type DeploymentReleaseMetaRecord,
  SOVEREIGN_DEPLOY_EVENT_TYPE,
  SovereignDeployError,
} from "@/lib/sovereign-deploy/types";

const TEST_SECRET = "test-sovereign-deploy-secret-key-123456";
const ROUTE_BASE =
  "https://signet.local/api/v2/docusend_papermaker/sovereign-deploy";

function createInMemoryRepository(): {
  repo: SovereignDeployRepository;
  calls: string[];
  store: Map<string, DeploymentReleaseMetaRecord>;
} {
  const store = new Map<string, DeploymentReleaseMetaRecord>();
  const calls: string[] = [];
  let seq = 1;

  const repo: SovereignDeployRepository = {
    async listByTeam(teamId, options) {
      calls.push(`listByTeam:${teamId}`);
      const all = Array.from(store.values()).filter((r) => r.teamId === teamId);
      const filtered = all.filter((r) => {
        if (options?.releaseTag && r.releaseTag !== options.releaseTag) {
          return false;
        }
        if (options?.status && r.status !== options.status) {
          return false;
        }
        return true;
      });
      return filtered.slice(0, options?.limit ?? 50);
    },

    async findById(teamId, id) {
      calls.push(`findById:${teamId}:${id}`);
      const record = store.get(id);
      if (!record || record.teamId !== teamId) return null;
      return record;
    },

    async findByIdempotencyKey(teamId, idempotencyKey) {
      calls.push(`findByIdempotencyKey:${teamId}:${idempotencyKey}`);
      for (const record of store.values()) {
        if (
          record.teamId === teamId &&
          record.idempotencyKey === idempotencyKey
        ) {
          return record;
        }
      }
      return null;
    },

    async create(data: CreateDeploymentReleaseRecordData) {
      calls.push(`create:${data.teamId}:${data.idempotencyKey}`);
      const now = new Date();
      const record: DeploymentReleaseMetaRecord = {
        id: `rel-${seq++}`,
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        releaseTag: data.releaseTag,
        chartVersion: data.chartVersion,
        airGapped: data.airGapped,
        bootLatencySec: data.bootLatencySec,
        bundleSha256: data.bundleSha256,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
        createdAt: now,
        updatedAt: now,
      };
      store.set(record.id, record);
      return record;
    },

    async updateWithVersion(data: UpdateDeploymentReleaseRecordData) {
      calls.push(
        `updateWithVersion:${data.teamId}:${data.id}:v${data.expectedVersion}`,
      );
      const existing = store.get(data.id);
      if (
        !existing ||
        existing.teamId !== data.teamId ||
        existing.version !== data.expectedVersion
      ) {
        return null;
      }
      const updated: DeploymentReleaseMetaRecord = {
        ...existing,
        status: data.status,
        bootLatencySec: data.bootLatencySec,
        airGapped: data.airGapped,
        bundleSha256: data.bundleSha256,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        version: data.nextVersion,
        updatedAt: new Date(),
      };
      store.set(updated.id, updated);
      return updated;
    },

    async deleteById(teamId, id) {
      calls.push(`deleteById:${teamId}:${id}`);
      const existing = store.get(id);
      if (!existing || existing.teamId !== teamId) return false;
      return store.delete(id);
    },
  };

  return { repo, calls, store };
}

function makeAuthDeps(
  overrides?: Partial<AuthDependencies>,
): Partial<AuthDependencies> {
  return {
    getSessionUserId: async () => "user-1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...(overrides ?? {}),
  };
}

describe("R35-F31 Sovereign Deploy crypto & integrity", () => {
  it("computes deterministic SHA-256 bundle digest independent of key order", () => {
    const a = computeBundleSha256({
      releaseTag: "v2.1.0",
      chartVersion: "2.1.0",
      airGapped: true,
      payloadJson: { z: 1, a: { d: 4, c: 3 } },
    });
    const b = computeBundleSha256({
      releaseTag: "v2.1.0",
      chartVersion: "2.1.0",
      airGapped: true,
      payloadJson: { a: { c: 3, d: 4 }, z: 1 },
    });
    assert.match(a, /^[a-f0-9]{64}$/);
    assert.equal(a, b);
  });

  it("computes and verifies HMAC-SHA256 audit checksums", () => {
    const payload = {
      teamId: "team-a",
      idempotencyKey: "idem-1",
      releaseTag: "v2.1.0",
      chartVersion: "2.1.0",
      airGapped: true,
      bootLatencySec: 42,
      bundleSha256: computeBundleSha256({
        releaseTag: "v2.1.0",
        chartVersion: "2.1.0",
        airGapped: true,
      }),
      status: "RECONCILED" as const,
      version: 1,
    };
    const checksum = computeAuditChecksum(payload, TEST_SECRET);
    assert.equal(verifyAuditChecksum(payload, checksum, TEST_SECRET), true);
    assert.equal(
      verifyAuditChecksum(
        { ...payload, bootLatencySec: 99 },
        checksum,
        TEST_SECRET,
      ),
      false,
    );
  });
});

describe("R35-F31 SovereignDeployService resilience & semantics", () => {
  it("deduplicates idempotent creates, enforces <90s boot SLA, and emits CloudEvents 1.0", async () => {
    const { repo, calls } = createInMemoryRepository();
    const service = new SovereignDeployService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const first = await service.createRelease("team-a", "user-1", {
      idempotencyKey: "idem-sla-ok",
      releaseTag: "v3.0.0",
      chartVersion: "3.0.0",
      airGapped: true,
      bootLatencySec: 45,
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.record.status, "RECONCILED");
    assert.equal(first.reconciliation.slaCompliant, true);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, SOVEREIGN_DEPLOY_EVENT_TYPE);

    const dup = await service.createRelease("team-a", "user-1", {
      idempotencyKey: "idem-sla-ok",
      releaseTag: "v3.0.0",
      chartVersion: "3.0.0",
      airGapped: true,
      bootLatencySec: 45,
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.record.id, first.record.id);

    const slow = await service.createRelease("team-a", "user-1", {
      idempotencyKey: "idem-sla-breach",
      releaseTag: "v3.0.1",
      chartVersion: "3.0.1",
      airGapped: true,
      bootLatencySec: 120,
    });
    assert.equal(slow.record.status, "DEGRADED");
    assert.equal(slow.reconciliation.slaCompliant, false);
    assert.ok(calls.some((c) => c.startsWith("create:team-a:idem-sla-ok")));
  });

  it("enforces optimistic locking (409) and tenant isolation", async () => {
    const { repo } = createInMemoryRepository();
    const service = new SovereignDeployService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const created = await service.createRelease("team-a", "user-1", {
      idempotencyKey: "idem-lock",
      releaseTag: "v1.0.0",
      chartVersion: "1.0.0",
    });

    await assert.rejects(
      () =>
        service.updateRelease("team-a", {
          id: created.record.id,
          expectedVersion: 99,
          status: "DEPLOYING",
        }),
      (err: unknown) =>
        err instanceof SovereignDeployError && err.httpStatus === 409,
    );

    await assert.rejects(
      () =>
        service.updateRelease("team-b", {
          id: created.record.id,
          expectedVersion: 1,
          status: "DEPLOYING",
        }),
      (err: unknown) =>
        err instanceof SovereignDeployError && err.httpStatus === 404,
    );
  });

  it("enforces token-bucket rate limiter (429) and sliding-window circuit breaker (503)", async () => {
    const { repo } = createInMemoryRepository();
    const limiter = new TenantTokenBucketRateLimiter(1, 0.001);
    const rateLimitedService = new SovereignDeployService({
      repository: repo,
      rateLimiter: limiter,
      signingSecret: TEST_SECRET,
    });

    await rateLimitedService.listReleases("team-rl");
    await assert.rejects(
      () => rateLimitedService.listReleases("team-rl"),
      (err: unknown) =>
        err instanceof SovereignDeployError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMITED",
    );

    const failingRepo: SovereignDeployRepository = {
      ...repo,
      async listByTeam() {
        throw new Error("DB down");
      },
    };
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const breakerService = new SovereignDeployService({
      repository: failingRepo,
      circuitBreaker: breaker,
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      signingSecret: TEST_SECRET,
    });

    for (let i = 0; i < 5; i++) {
      await assert.rejects(() => breakerService.listReleases("team-cb"));
    }

    await assert.rejects(
      () => breakerService.listReleases("team-cb"),
      (err: unknown) =>
        err instanceof SovereignDeployError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN",
    );
  });
});

describe("R35-F31 API route handlers", () => {
  it("handles 201, 200, 400, 401, 403, and 409 with Cache-Control: no-store", async () => {
    const { repo } = createInMemoryRepository();
    const service = new SovereignDeployService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    // 401 unauthenticated
    const unauthRes = await handleGet(
      new Request(`${ROUTE_BASE}?teamId=team-a`),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofRes = await handleGet(
      new Request(`${ROUTE_BASE}?teamId=team-a`, {
        headers: { "x-tenant-id": "team-evil" },
      }),
      {
        service,
        authDeps: makeAuthDeps(),
      },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 400 validation error
    const badRes = await handlePost(
      new Request(`${ROUTE_BASE}?teamId=team-a`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ teamId: "team-a" }),
      }),
      {
        service,
        authDeps: makeAuthDeps(),
      },
    );
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 201 create
    const createRes = await handlePost(
      new Request(`${ROUTE_BASE}?teamId=team-a`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team-a",
          idempotencyKey: "route-idem-1",
          releaseTag: "v4.0.0",
          chartVersion: "4.0.0",
          airGapped: true,
          bootLatencySec: 38,
        }),
      }),
      {
        service,
        authDeps: makeAuthDeps(),
      },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      data: { id: string; version: number };
      event: { type: string };
    };
    assert.equal(createdBody.event.type, SOVEREIGN_DEPLOY_EVENT_TYPE);

    // 200 list
    const listRes = await handleGet(
      new Request(`${ROUTE_BASE}?teamId=team-a`),
      {
        service,
        authDeps: makeAuthDeps(),
      },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    // 409 optimistic lock conflict
    const conflictRes = await handlePatch(
      new Request(`${ROUTE_BASE}?teamId=team-a`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team-a",
          id: createdBody.data.id,
          expectedVersion: 5,
          status: "ROLLED_BACK",
        }),
      }),
      {
        service,
        authDeps: makeAuthDeps(),
      },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 patch
    const patchRes = await handlePatch(
      new Request(`${ROUTE_BASE}?teamId=team-a`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team-a",
          id: createdBody.data.id,
          expectedVersion: createdBody.data.version,
          status: "DEPLOYING",
        }),
      }),
      {
        service,
        authDeps: makeAuthDeps(),
      },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 200 delete
    const deleteRes = await handleDelete(
      new Request(`${ROUTE_BASE}?teamId=team-a&id=${createdBody.data.id}`, {
        method: "DELETE",
      }),
      {
        service,
        authDeps: makeAuthDeps(),
      },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
