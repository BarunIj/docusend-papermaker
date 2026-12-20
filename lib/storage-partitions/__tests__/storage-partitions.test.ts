import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { createStoragePartitionsRouteHandlers } from "@/app/api/v2/docusend_papermaker/storage-partitions/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  computePartitionAuditChecksum,
  computeSha256Hex,
  createStoragePartitionsService,
  PrismaStoragePartitionsRepository,
  resolveStoragePartitionsSecret,
  STORAGE_PARTITIONS_EVENT_TYPE,
  STORAGE_PARTITIONS_FEATURE_ID,
  StoragePartitionError,
  verifyBackupChecksumSha256,
  verifyPartitionAuditChecksum,
  type CreateStoragePartitionPersistenceInput,
  type ListStoragePartitionsQuery,
  type PrismaStoragePartitionRow,
  type StoragePartitionActor,
  type StoragePartitionPrismaClient,
  type StoragePartitionRecord,
  type StoragePartitionsRepository,
  type UpdateStoragePartitionPersistenceInput,
} from "@/lib/storage-partitions";

const TEST_SECRET = "test-signing-secret-r35-f17-32bytes-minimum";
const TEAM_A = "team_alpha_001";
const TEAM_B = "team_beta_002";
const USER_ADMIN = "user_admin_001";

const ADMIN_ACTOR: StoragePartitionActor = {
  userId: USER_ADMIN,
  teamId: TEAM_A,
  role: "ADMIN",
};

function createTestBackupManifest(label = "partition-2026-12"): {
  manifest: string;
  checksum: string;
} {
  const manifest = JSON.stringify({
    label,
    engine: "postgresql-16",
    objectStore: "s3://signet-backups/partitions",
  });
  return {
    manifest,
    checksum: computeSha256Hex(manifest),
  };
}

function createFakeRepository(
  seed: StoragePartitionRecord[] = [],
): StoragePartitionsRepository & { records: StoragePartitionRecord[] } {
  const records = [...seed];
  let seq = 1;

  return {
    records,
    async findById(teamId: string, id: string) {
      return records.find((r) => r.teamId === teamId && r.id === id) ?? null;
    },
    async findByIdempotencyKey(teamId: string, idempotencyKey: string) {
      return (
        records.find(
          (r) => r.teamId === teamId && r.idempotencyKey === idempotencyKey,
        ) ?? null
      );
    },
    async list(query: ListStoragePartitionsQuery) {
      return records
        .filter((r) => {
          if (r.teamId !== query.teamId) return false;
          if (query.status && r.status !== query.status) return false;
          if (query.storageTier && r.storageTier !== query.storageTier) {
            return false;
          }
          if (query.partitionKey && r.partitionKey !== query.partitionKey) {
            return false;
          }
          return true;
        })
        .slice(0, query.limit);
    },
    async create(input: CreateStoragePartitionPersistenceInput) {
      const nowIso = new Date().toISOString();
      const record: StoragePartitionRecord = {
        id: `sp_rec_${seq++}`,
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        partitionKey: input.partitionKey,
        storageTier: input.storageTier,
        rangeStart: input.rangeStart,
        rangeEnd: input.rangeEnd,
        rowCount: input.rowCount,
        sizeBytes: input.sizeBytes,
        backupChecksum: input.backupChecksum,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      records.push(record);
      return record;
    },
    async updateWithOptimisticLock(
      input: UpdateStoragePartitionPersistenceInput,
    ) {
      const idx = records.findIndex(
        (r) =>
          r.teamId === input.teamId &&
          r.id === input.id &&
          r.version === input.expectedVersion,
      );
      if (idx === -1) return null;
      const current = records[idx];
      const updated: StoragePartitionRecord = {
        ...current,
        storageTier: input.storageTier,
        rowCount: input.rowCount,
        sizeBytes: input.sizeBytes,
        backupChecksum: input.backupChecksum,
        status: input.status,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        version: current.version + 1,
        updatedAt: new Date().toISOString(),
      };
      records[idx] = updated;
      return updated;
    },
    async delete(teamId: string, id: string, expectedVersion?: number) {
      const idx = records.findIndex(
        (r) =>
          r.teamId === teamId &&
          r.id === id &&
          (expectedVersion === undefined || r.version === expectedVersion),
      );
      if (idx === -1) return false;
      records.splice(idx, 1);
      return true;
    },
  };
}

describe("R35-F17 Storage Partitions — Crypto", () => {
  const originalEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    originalEnv.STORAGE_PARTITIONS_SIGNING_SECRET =
      process.env.STORAGE_PARTITIONS_SIGNING_SECRET;
    originalEnv.DOCUSEND_SIGNING_SECRET = process.env.DOCUSEND_SIGNING_SECRET;
    originalEnv.NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it("throws EnvConfigError when no signing secret env var is set (no hardcoded fallback)", () => {
    delete process.env.STORAGE_PARTITIONS_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    assert.throws(() => resolveStoragePartitionsSecret(), EnvConfigError);

    process.env.STORAGE_PARTITIONS_SIGNING_SECRET = "too-short";
    assert.throws(() => resolveStoragePartitionsSecret(), EnvConfigError);
  });

  it("computes and verifies deterministic HMAC-SHA256 audit checksums and SHA-256 backup checksums", () => {
    const { manifest, checksum } = createTestBackupManifest("p-2026-12");
    assert.equal(checksum.length, 64);
    assert.equal(verifyBackupChecksumSha256(manifest, checksum), true);
    assert.equal(
      verifyBackupChecksumSha256(`${manifest}-tampered`, checksum),
      false,
    );

    const fields = {
      teamId: TEAM_A,
      idempotencyKey: "idem-crypto-1",
      partitionKey: "events_2026_12",
      storageTier: "HOT" as const,
      rangeStart: "2026-12-01",
      rangeEnd: "2026-12-31",
      rowCount: 1500,
      sizeBytes: 4096,
      backupChecksum: checksum,
      status: "ACTIVE" as const,
      version: 1,
      payloadJson: { b: 2, a: 1 },
    };

    const digest1 = computePartitionAuditChecksum(fields, TEST_SECRET);
    const digest2 = computePartitionAuditChecksum(
      { ...fields, payloadJson: { a: 1, b: 2 } },
      TEST_SECRET,
    );

    assert.equal(digest1.length, 64);
    assert.equal(digest1, digest2);
    assert.equal(
      verifyPartitionAuditChecksum(fields, digest1, TEST_SECRET),
      true,
    );
    assert.equal(
      verifyPartitionAuditChecksum(
        { ...fields, rowCount: 1501 },
        digest1,
        TEST_SECRET,
      ),
      false,
    );
    assert.equal(
      verifyPartitionAuditChecksum(
        fields,
        digest1,
        "different-secret-at-least-16-chars",
      ),
      false,
    );
  });
});

describe("R35-F17 Storage Partitions — Service Resilience & Business Rules", () => {
  it("enforces tenant isolation, idempotency deduplication, optimistic locking, backup SHA-256, and CloudEvents 1.0", async () => {
    const repo = createFakeRepository();
    const service = createStoragePartitionsService({
      repository: repo,
      resolveSecret: () => TEST_SECRET,
    });
    const { manifest, checksum } = createTestBackupManifest("p-service-1");

    // Cross-tenant attempt rejected with 403
    await assert.rejects(
      () =>
        service.createPartition(ADMIN_ACTOR, {
          teamId: TEAM_B,
          idempotencyKey: "idem-cross-tenant",
          partitionKey: "events_2026_12",
          storageTier: "HOT",
          rangeStart: "2026-12-01",
          rangeEnd: "2026-12-31",
          rowCount: 100,
          sizeBytes: 2048,
          backupChecksum: checksum,
          status: "ACTIVE",
          payloadJson: { backupManifest: manifest },
        }),
      (err: unknown) =>
        err instanceof StoragePartitionError &&
        err.httpStatus === 403 &&
        err.code === "CROSS_TENANT_ACCESS",
    );

    // Mismatched backupChecksum rejected with 400
    await assert.rejects(
      () =>
        service.createPartition(ADMIN_ACTOR, {
          teamId: TEAM_A,
          idempotencyKey: "idem-bad-sha",
          partitionKey: "events_2026_12",
          storageTier: "HOT",
          rangeStart: "2026-12-01",
          rangeEnd: "2026-12-31",
          rowCount: 100,
          sizeBytes: 2048,
          backupChecksum: "a".repeat(64),
          status: "ACTIVE",
          payloadJson: { backupManifest: manifest },
        }),
      (err: unknown) =>
        err instanceof StoragePartitionError &&
        err.httpStatus === 400 &&
        err.code === "INVALID_BACKUP_CHECKSUM",
    );

    // Create partition
    const created = await service.createPartition(ADMIN_ACTOR, {
      teamId: TEAM_A,
      idempotencyKey: "idem-1",
      partitionKey: "events_2026_12",
      storageTier: "HOT",
      rangeStart: "2026-12-01",
      rangeEnd: "2026-12-31",
      rowCount: 500,
      sizeBytes: 8192,
      backupChecksum: checksum,
      status: "ACTIVE",
      payloadJson: { backupManifest: manifest },
    });

    assert.equal(created.featureId, STORAGE_PARTITIONS_FEATURE_ID);
    assert.equal(created.deduplicated, false);
    assert.equal(created.record.version, 1);
    assert.equal(created.event.specversion, "1.0");
    assert.equal(created.event.type, STORAGE_PARTITIONS_EVENT_TYPE);
    assert.equal(created.event.data.action, "created");
    assert.equal(service.verifyPartitionBackup(created.record, manifest), true);

    // Idempotent retry returns deduplicated=true without duplicating DB row
    const retry = await service.createPartition(ADMIN_ACTOR, {
      teamId: TEAM_A,
      idempotencyKey: "idem-1",
      partitionKey: "events_2026_12",
      storageTier: "HOT",
      rangeStart: "2026-12-01",
      rangeEnd: "2026-12-31",
      rowCount: 500,
      sizeBytes: 8192,
      backupChecksum: checksum,
      status: "ACTIVE",
      payloadJson: { backupManifest: manifest },
    });
    assert.equal(retry.deduplicated, true);
    assert.equal(retry.record.id, created.record.id);
    assert.equal(repo.records.length, 1);

    // Conflicting idempotency key with different partitionKey -> 409
    await assert.rejects(
      () =>
        service.createPartition(ADMIN_ACTOR, {
          teamId: TEAM_A,
          idempotencyKey: "idem-1",
          partitionKey: "events_2027_01",
          storageTier: "HOT",
          rangeStart: "2026-12-01",
          rangeEnd: "2026-12-31",
          rowCount: 500,
          sizeBytes: 8192,
          backupChecksum: checksum,
          status: "ACTIVE",
          payloadJson: { backupManifest: manifest },
        }),
      (err: unknown) =>
        err instanceof StoragePartitionError &&
        err.httpStatus === 409 &&
        err.code === "IDEMPOTENCY_CONFLICT",
    );

    // Optimistic locking update succeeds on v1 -> v2
    const updated = await service.updatePartition(ADMIN_ACTOR, {
      teamId: TEAM_A,
      id: created.record.id,
      expectedVersion: 1,
      status: "ARCHIVED",
      storageTier: "COLD",
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "ARCHIVED");
    assert.equal(updated.record.storageTier, "COLD");
    assert.equal(updated.event.data.action, "updated");

    // Stale expectedVersion=1 rejected with 409 OPTIMISTIC_LOCK_CONFLICT
    await assert.rejects(
      () =>
        service.updatePartition(ADMIN_ACTOR, {
          teamId: TEAM_A,
          id: created.record.id,
          expectedVersion: 1,
          status: "RESTORING",
        }),
      (err: unknown) =>
        err instanceof StoragePartitionError &&
        err.httpStatus === 409 &&
        err.code === "OPTIMISTIC_LOCK_CONFLICT",
    );
  });

  it("enforces token-bucket rate limiting (429) and sliding-window circuit breaker (5 fails / 30s -> 503)", async () => {
    const repo = createFakeRepository();
    const rateLimiter = new TenantTokenBucketRateLimiter(2, 0.1);
    const service = createStoragePartitionsService({
      repository: repo,
      rateLimiter,
      resolveSecret: () => TEST_SECRET,
      now: () => 1_700_000_000_000,
    });

    await service.listPartitions(ADMIN_ACTOR, { teamId: TEAM_A, limit: 10 });
    await service.listPartitions(ADMIN_ACTOR, { teamId: TEAM_A, limit: 10 });

    await assert.rejects(
      () => service.listPartitions(ADMIN_ACTOR, { teamId: TEAM_A, limit: 10 }),
      (err: unknown) =>
        err instanceof StoragePartitionError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMITED" &&
        typeof err.retryAfterSec === "number" &&
        err.retryAfterSec >= 1,
    );

    // Sliding-window circuit breaker: 5 backend failures within 30s open circuit
    let currentTime = 1_700_000_000_000;
    const failingRepo: StoragePartitionsRepository = {
      async findById() {
        throw new Error("pg connection lost");
      },
      async findByIdempotencyKey() {
        throw new Error("pg connection lost");
      },
      async list() {
        throw new Error("pg connection lost");
      },
      async create() {
        throw new Error("pg connection lost");
      },
      async updateWithOptimisticLock() {
        throw new Error("pg connection lost");
      },
      async delete() {
        throw new Error("pg connection lost");
      },
    };

    const cbService = createStoragePartitionsService({
      repository: failingRepo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      resolveSecret: () => TEST_SECRET,
      now: () => currentTime,
    });

    for (let i = 0; i < 5; i += 1) {
      currentTime += 1_000;
      await assert.rejects(
        () =>
          cbService.listPartitions(ADMIN_ACTOR, { teamId: TEAM_A, limit: 10 }),
        (err: unknown) =>
          err instanceof StoragePartitionError &&
          err.httpStatus === 503 &&
          err.code === "STORAGE_BACKEND_ERROR",
      );
    }

    // 6th call fails fast with CIRCUIT_OPEN
    currentTime += 500;
    await assert.rejects(
      () =>
        cbService.listPartitions(ADMIN_ACTOR, { teamId: TEAM_A, limit: 10 }),
      (err: unknown) =>
        err instanceof StoragePartitionError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN",
    );
  });
});

describe("R35-F17 Storage Partitions — Mock Prisma Repository Adapter", () => {
  it("delegates CRUD operations to prisma.storagePartitionCatalog with BigInt sizeBytes and optimistic lock", async () => {
    const calls: Array<{ method: string; args: unknown }> = [];
    const { checksum } = createTestBackupManifest("prisma-adapter");
    const nowDate = new Date("2026-12-18T12:00:00.000Z");

    const sampleRow: PrismaStoragePartitionRow = {
      id: "cat_001",
      teamId: TEAM_A,
      idempotencyKey: "idem-prisma-1",
      partitionKey: "audit_2026_12",
      storageTier: "HOT",
      rangeStart: "2026-12-01",
      rangeEnd: "2026-12-31",
      rowCount: 1200,
      sizeBytes: BigInt(65536),
      backupChecksum: checksum,
      status: "ACTIVE",
      version: 1,
      auditChecksum: "b".repeat(64),
      payloadJson: { bucket: "signet-r35" },
      createdByUserId: USER_ADMIN,
      createdAt: nowDate,
      updatedAt: nowDate,
    };

    const mockPrisma: StoragePartitionPrismaClient = {
      storagePartitionCatalog: {
        async findFirst(args) {
          calls.push({ method: "findFirst", args });
          return { ...sampleRow, version: 2, status: "ARCHIVED" };
        },
        async findUnique(args) {
          calls.push({ method: "findUnique", args });
          return sampleRow;
        },
        async findMany(args) {
          calls.push({ method: "findMany", args });
          return [sampleRow];
        },
        async create(args) {
          calls.push({ method: "create", args });
          return sampleRow;
        },
        async updateMany(args) {
          calls.push({ method: "updateMany", args });
          return { count: 1 };
        },
        async deleteMany(args) {
          calls.push({ method: "deleteMany", args });
          return { count: 1 };
        },
      },
    };

    const repo = new PrismaStoragePartitionsRepository(mockPrisma);

    const created = await repo.create({
      teamId: TEAM_A,
      idempotencyKey: "idem-prisma-1",
      partitionKey: "audit_2026_12",
      storageTier: "HOT",
      rangeStart: "2026-12-01",
      rangeEnd: "2026-12-31",
      rowCount: 1200,
      sizeBytes: 65536,
      backupChecksum: checksum,
      status: "ACTIVE",
      version: 1,
      auditChecksum: "b".repeat(64),
      payloadJson: { bucket: "signet-r35" },
      createdByUserId: USER_ADMIN,
    });

    assert.equal(created.sizeBytes, 65536);
    assert.equal(calls[0].method, "create");
    const createData = (calls[0].args as { data: Record<string, unknown> })
      .data;
    assert.equal(createData.sizeBytes, BigInt(65536));

    const byIdem = await repo.findByIdempotencyKey(TEAM_A, "idem-prisma-1");
    assert.equal(byIdem?.id, "cat_001");

    const listed = await repo.list({
      teamId: TEAM_A,
      status: "ACTIVE",
      limit: 20,
    });
    assert.equal(listed.length, 1);

    const updated = await repo.updateWithOptimisticLock({
      teamId: TEAM_A,
      id: "cat_001",
      expectedVersion: 1,
      storageTier: "COLD",
      rowCount: 1200,
      sizeBytes: 65536,
      backupChecksum: checksum,
      status: "ARCHIVED",
      auditChecksum: "c".repeat(64),
      payloadJson: { bucket: "signet-r35" },
    });
    assert.equal(updated?.version, 2);
    assert.equal(updated?.status, "ARCHIVED");

    const deleted = await repo.delete(TEAM_A, "cat_001", 2);
    assert.equal(deleted, true);
    assert.deepEqual(
      calls.map((c) => c.method),
      [
        "create",
        "findUnique",
        "findMany",
        "updateMany",
        "findFirst",
        "deleteMany",
      ],
    );
  });
});

describe("R35-F17 Storage Partitions — Route Handlers", () => {
  function makeAuthDeps(
    role: "ADMIN" | "MANAGER" | "MEMBER" = "ADMIN",
    authenticated = true,
  ): Partial<AuthDependencies> {
    return {
      async getSessionUserId() {
        return authenticated ? USER_ADMIN : null;
      },
      async findRestrictedToken() {
        return null;
      },
      async findUserTeamMembership(_userId, teamId) {
        if (teamId !== TEAM_A) return null;
        return { role, status: "ACTIVE", blockedAt: null };
      },
    };
  }

  it("handles 201/200/400/401/403/409/429 and sets Cache-Control: no-store", async () => {
    const repo = createFakeRepository();
    const service = createStoragePartitionsService({
      repository: repo,
      resolveSecret: () => TEST_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(10, 1),
    });
    const handlers = createStoragePartitionsRouteHandlers({
      service,
      authDeps: makeAuthDeps("ADMIN", true),
    });

    const { manifest, checksum } = createTestBackupManifest("route-test");

    // 400 validation error on invalid checksum
    const badRes = await handlers.POST(
      new Request(
        "https://app.signet.local/api/v2/docusend_papermaker/storage-partitions",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            idempotencyKey: "idem-bad",
            partitionKey: "events_2026_12",
            rangeStart: "2026-12-01",
            rangeEnd: "2026-12-31",
            backupChecksum: "not-a-sha256",
          }),
        },
      ),
    );
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 403 spoofed x-tenant-id header rejected by requireTeamAuth
    const spoofRes = await handlers.GET(
      new Request(
        `https://app.signet.local/api/v2/docusend_papermaker/storage-partitions?teamId=${TEAM_A}`,
        {
          method: "GET",
          headers: { "x-tenant-id": TEAM_B },
        },
      ),
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated request
    const unauthHandlers = createStoragePartitionsRouteHandlers({
      service,
      authDeps: makeAuthDeps("ADMIN", false),
    });
    const unauthRes = await unauthHandlers.GET(
      new Request(
        `https://app.signet.local/api/v2/docusend_papermaker/storage-partitions?teamId=${TEAM_A}`,
      ),
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 201 Created on POST
    const createRes = await handlers.POST(
      new Request(
        "https://app.signet.local/api/v2/docusend_papermaker/storage-partitions",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            idempotencyKey: "idem-route-1",
            partitionKey: "events_2026_12",
            storageTier: "HOT",
            rangeStart: "2026-12-01",
            rangeEnd: "2026-12-31",
            rowCount: 250,
            sizeBytes: 4096,
            backupChecksum: checksum,
            status: "ACTIVE",
            payloadJson: { backupManifest: manifest },
          }),
        },
      ),
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      record: StoragePartitionRecord;
    };
    assert.equal(createdBody.record.version, 1);

    // 200 OK on GET
    const listRes = await handlers.GET(
      new Request(
        `https://app.signet.local/api/v2/docusend_papermaker/storage-partitions?teamId=${TEAM_A}`,
      ),
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");
    const listBody = (await listRes.json()) as {
      items: StoragePartitionRecord[];
      total: number;
    };
    assert.equal(listBody.total, 1);

    // 200 OK on PATCH
    const patchRes = await handlers.PATCH(
      new Request(
        "https://app.signet.local/api/v2/docusend_papermaker/storage-partitions",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            id: createdBody.record.id,
            expectedVersion: 1,
            status: "DEGRADED",
          }),
        },
      ),
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 409 Conflict on stale version PATCH
    const conflictRes = await handlers.PATCH(
      new Request(
        "https://app.signet.local/api/v2/docusend_papermaker/storage-partitions",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            id: createdBody.record.id,
            expectedVersion: 1,
            status: "ACTIVE",
          }),
        },
      ),
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 403 Insufficient role for MEMBER attempting DELETE
    const memberHandlers = createStoragePartitionsRouteHandlers({
      service,
      authDeps: makeAuthDeps("MEMBER", true),
    });
    const forbiddenDeleteRes = await memberHandlers.DELETE(
      new Request(
        `https://app.signet.local/api/v2/docusend_papermaker/storage-partitions?teamId=${TEAM_A}&id=${createdBody.record.id}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(forbiddenDeleteRes.status, 403);
    assert.equal(forbiddenDeleteRes.headers.get("cache-control"), "no-store");

    // 200 OK on ADMIN DELETE
    const deleteRes = await handlers.DELETE(
      new Request(
        `https://app.signet.local/api/v2/docusend_papermaker/storage-partitions?teamId=${TEAM_A}&id=${createdBody.record.id}&expectedVersion=2`,
        { method: "DELETE" },
      ),
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");

    // 429 Too Many Requests with Retry-After + Cache-Control: no-store
    const tightService = createStoragePartitionsService({
      repository: repo,
      resolveSecret: () => TEST_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.1),
      now: () => 1_700_000_000_000,
    });
    const tightHandlers = createStoragePartitionsRouteHandlers({
      service: tightService,
      authDeps: makeAuthDeps("ADMIN", true),
    });

    const firstOk = await tightHandlers.GET(
      new Request(
        `https://app.signet.local/api/v2/docusend_papermaker/storage-partitions?teamId=${TEAM_A}`,
      ),
    );
    assert.equal(firstOk.status, 200);

    const rateLimited = await tightHandlers.GET(
      new Request(
        `https://app.signet.local/api/v2/docusend_papermaker/storage-partitions?teamId=${TEAM_A}`,
      ),
    );
    assert.equal(rateLimited.status, 429);
    assert.equal(rateLimited.headers.get("cache-control"), "no-store");
    assert.ok(Number(rateLimited.headers.get("retry-after")) >= 1);
  });
});
