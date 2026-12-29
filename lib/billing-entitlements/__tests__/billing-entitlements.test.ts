import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createBillingEntitlementsHandlers } from "@/app/api/v2/docusend_papermaker/billing-entitlements/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  BILLING_ENTITLEMENTS_EVENT_TYPE,
  BILLING_ENTITLEMENTS_FEATURE_ID,
  BILLING_SIGNING_SECRET_ENV_VARS,
  BillingEntitlementServiceError,
  BillingEntitlementsService,
  PrismaBillingEntitlementsRepository,
  aggregateUsageByMeter,
  calculateOverageUnits,
  computeEntitlementAuditChecksum,
  evaluateEntitlementCheck,
  verifyEntitlementAuditChecksum,
  type BillingEntitlementRecord,
  type BillingEntitlementsRepository,
  type CreateBillingEntitlementRepoInput,
  type ListBillingEntitlementsQuery,
  type PrismaBillingEntitlementDelegate,
  type PrismaBillingEntitlementRow,
  type UpdateBillingEntitlementRepoInput,
} from "@/lib/billing-entitlements";

const TEST_SIGNING_SECRET = "test-billing-entitlements-secret-2026-hmac";

function createTestRepoDouble(initial: BillingEntitlementRecord[] = []): {
  repo: BillingEntitlementsRepository;
  store: BillingEntitlementRecord[];
} {
  const store: BillingEntitlementRecord[] = [...initial];
  let seq = 1;

  const repo: BillingEntitlementsRepository = {
    async findById(teamId, id) {
      return store.find((r) => r.teamId === teamId && r.id === id) ?? null;
    },
    async findByIdempotencyKey(teamId, idempotencyKey) {
      return (
        store.find(
          (r) => r.teamId === teamId && r.idempotencyKey === idempotencyKey,
        ) ?? null
      );
    },
    async list(query: ListBillingEntitlementsQuery) {
      const filtered = store.filter((r) => {
        if (r.teamId !== query.teamId) return false;
        if (query.meterKey && r.meterKey !== query.meterKey) return false;
        if (query.status && r.status !== query.status) return false;
        if (query.planTier && r.planTier !== query.planTier) return false;
        if (
          query.windowStart &&
          Date.parse(r.periodEnd) < Date.parse(query.windowStart)
        ) {
          return false;
        }
        if (
          query.windowEnd &&
          Date.parse(r.periodStart) > Date.parse(query.windowEnd)
        ) {
          return false;
        }
        return true;
      });
      const offset = query.offset ?? 0;
      const limit = query.limit ?? 50;
      return {
        items: filtered.slice(offset, offset + limit),
        total: filtered.length,
      };
    },
    async create(input: CreateBillingEntitlementRepoInput) {
      const nowIso = new Date().toISOString();
      const record: BillingEntitlementRecord = {
        id: `ent_${seq++}`,
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        planTier: input.planTier,
        meterKey: input.meterKey,
        quotaLimit: input.quotaLimit,
        usedUnits: input.usedUnits,
        periodStart: input.periodStart.toISOString(),
        periodEnd: input.periodEnd.toISOString(),
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      store.push(record);
      return record;
    },
    async updateOptimistic(input: UpdateBillingEntitlementRepoInput) {
      const idx = store.findIndex(
        (r) =>
          r.id === input.id &&
          r.teamId === input.teamId &&
          r.version === input.expectedVersion,
      );
      if (idx === -1) return null;
      const updated: BillingEntitlementRecord = {
        ...store[idx],
        planTier: input.planTier,
        quotaLimit: input.quotaLimit,
        usedUnits: input.usedUnits,
        periodStart: input.periodStart.toISOString(),
        periodEnd: input.periodEnd.toISOString(),
        status: input.status,
        version: input.nextVersion,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        updatedAt: new Date().toISOString(),
      };
      store[idx] = updated;
      return updated;
    },
    async deleteById(teamId, id, expectedVersion) {
      const idx = store.findIndex(
        (r) =>
          r.id === id &&
          r.teamId === teamId &&
          (expectedVersion === undefined || r.version === expectedVersion),
      );
      if (idx === -1) return false;
      store.splice(idx, 1);
      return true;
    },
  };

  return { repo, store };
}

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_admin_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_userId, _teamId) => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F20 Billing Entitlements — Crypto", () => {
  it("computes and verifies deterministic HMAC-SHA256 audit checksums", () => {
    const inputA = {
      teamId: "team_1",
      idempotencyKey: "idem_1",
      planTier: "pro",
      meterKey: "documents.published",
      quotaLimit: 1000,
      usedUnits: 250,
      periodStart: "2026-12-01T00:00:00.000Z",
      periodEnd: "2027-01-01T00:00:00.000Z",
      status: "ACTIVE" as const,
      version: 1,
      payloadJson: { b: 2, a: 1 },
    };
    const inputB = {
      ...inputA,
      payloadJson: { a: 1, b: 2 },
    };

    const hexA = computeEntitlementAuditChecksum(inputA, TEST_SIGNING_SECRET);
    const hexB = computeEntitlementAuditChecksum(inputB, TEST_SIGNING_SECRET);

    assert.equal(hexA.length, 64);
    assert.equal(hexA, hexB);
    assert.equal(
      verifyEntitlementAuditChecksum(inputA, hexA, TEST_SIGNING_SECRET),
      true,
    );
    assert.equal(
      verifyEntitlementAuditChecksum(
        { ...inputA, usedUnits: 251 },
        hexA,
        TEST_SIGNING_SECRET,
      ),
      false,
    );
  });

  it("throws EnvConfigError when no signing secret is configured (zero hardcoded fallback)", () => {
    const saved: Record<string, string | undefined> = {};
    for (const key of BILLING_SIGNING_SECRET_ENV_VARS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }

    try {
      assert.throws(
        () =>
          computeEntitlementAuditChecksum({
            teamId: "team_1",
            idempotencyKey: "idem_no_secret",
            planTier: "pro",
            meterKey: "api.calls",
            quotaLimit: 100,
            usedUnits: 0,
            periodStart: "2026-12-01T00:00:00.000Z",
            periodEnd: "2027-01-01T00:00:00.000Z",
            status: "ACTIVE",
            version: 1,
            payloadJson: {},
          }),
        (err: unknown) => err instanceof EnvConfigError,
      );
    } finally {
      for (const key of BILLING_SIGNING_SECRET_ENV_VARS) {
        if (saved[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = saved[key];
        }
      }
    }
  });
});

describe("R35-F20 Billing Entitlements — Usage Aggregation & Entitlement Checks", () => {
  const sampleRecords: BillingEntitlementRecord[] = [
    {
      id: "e1",
      teamId: "team_1",
      idempotencyKey: "k1",
      planTier: "pro",
      meterKey: "documents.published",
      quotaLimit: 100,
      usedUnits: 120,
      periodStart: "2026-12-01T00:00:00.000Z",
      periodEnd: "2026-12-31T23:59:59.000Z",
      status: "ACTIVE",
      version: 1,
      auditChecksum: "a".repeat(64),
      payloadJson: {},
      createdByUserId: "u1",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: "e2",
      teamId: "team_1",
      idempotencyKey: "k2",
      planTier: "pro",
      meterKey: "storage.gb",
      quotaLimit: 50,
      usedUnits: 20,
      periodStart: "2026-12-01T00:00:00.000Z",
      periodEnd: "2026-12-31T23:59:59.000Z",
      status: "ACTIVE",
      version: 1,
      auditChecksum: "b".repeat(64),
      payloadJson: {},
      createdByUserId: "u1",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: "e3",
      teamId: "team_1",
      idempotencyKey: "k3",
      planTier: "pro",
      meterKey: "api.calls",
      quotaLimit: 500,
      usedUnits: 50,
      periodStart: "2026-10-01T00:00:00.000Z",
      periodEnd: "2026-10-31T23:59:59.000Z",
      status: "SUSPENDED",
      version: 1,
      auditChecksum: "c".repeat(64),
      payloadJson: {},
      createdByUserId: "u1",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
  ];

  it("calculates overage and windowed usage aggregation accurately", () => {
    assert.equal(calculateOverageUnits(100, 120), 20);
    assert.equal(calculateOverageUnits(100, 80), 0);

    const summaries = aggregateUsageByMeter(sampleRecords, {
      start: "2026-12-01T00:00:00.000Z",
      end: "2026-12-31T23:59:59.000Z",
    });

    assert.equal(summaries.length, 2);
    const docs = summaries.find((s) => s.meterKey === "documents.published");
    assert.ok(docs);
    assert.equal(docs.overageUnits, 20);
    assert.equal(docs.remainingUnits, 0);
    assert.equal(docs.isOverQuota, true);
    assert.equal(docs.utilizationPct, 120);

    const storage = summaries.find((s) => s.meterKey === "storage.gb");
    assert.ok(storage);
    assert.equal(storage.overageUnits, 0);
    assert.equal(storage.remainingUnits, 30);
    assert.equal(storage.utilizationPct, 40);
  });

  it("evaluates entitlement checks across quota, overage, period, and status rules", () => {
    const within = evaluateEntitlementCheck(sampleRecords, {
      meterKey: "storage.gb",
      requestedUnits: 15,
      atTime: "2026-12-15T12:00:00.000Z",
    });
    assert.equal(within.allowed, true);
    assert.equal(within.reason, "WITHIN_QUOTA");
    assert.equal(within.remainingUnits, 15);

    const exceeded = evaluateEntitlementCheck(sampleRecords, {
      meterKey: "storage.gb",
      requestedUnits: 40,
      allowOverage: false,
      atTime: "2026-12-15T12:00:00.000Z",
    });
    assert.equal(exceeded.allowed, false);
    assert.equal(exceeded.reason, "QUOTA_EXCEEDED");
    assert.equal(exceeded.overageUnits, 10);

    const overageAllowed = evaluateEntitlementCheck(sampleRecords, {
      meterKey: "storage.gb",
      requestedUnits: 40,
      allowOverage: true,
      atTime: "2026-12-15T12:00:00.000Z",
    });
    assert.equal(overageAllowed.allowed, true);
    assert.equal(overageAllowed.reason, "OVERAGE_ALLOWED");

    const blocked = evaluateEntitlementCheck(sampleRecords, {
      meterKey: "api.calls",
      requestedUnits: 5,
      atTime: "2026-10-15T00:00:00.000Z",
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, "STATUS_BLOCKED");

    const outsidePeriod = evaluateEntitlementCheck(sampleRecords, {
      meterKey: "api.calls",
      requestedUnits: 5,
      atTime: "2026-12-15T00:00:00.000Z",
    });
    assert.equal(outsidePeriod.allowed, false);
    assert.equal(outsidePeriod.reason, "OUTSIDE_BILLING_PERIOD");

    const missing = evaluateEntitlementCheck(sampleRecords, {
      meterKey: "unknown.meter",
      requestedUnits: 1,
      atTime: "2026-12-15T00:00:00.000Z",
    });
    assert.equal(missing.allowed, false);
    assert.equal(missing.reason, "NO_ENTITLEMENT");
  });
});

describe("R35-F20 Billing Entitlements — Service Resilience, Idempotency, 409, 429 & Tenant Isolation", () => {
  it("deduplicates creates by [teamId, idempotencyKey] and emits CloudEvents 1.0", async () => {
    const { repo } = createTestRepoDouble();
    const service = new BillingEntitlementsService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });

    const first = await service.createEntitlement({
      teamId: "team_alpha",
      idempotencyKey: "idem_unique_1",
      planTier: "pro",
      meterKey: "documents.published",
      quotaLimit: 500,
      usedUnits: 10,
      periodStart: "2026-12-01T00:00:00.000Z",
      periodEnd: "2027-01-01T00:00:00.000Z",
      createdByUserId: "user_1",
    });

    assert.equal(first.created, true);
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, BILLING_ENTITLEMENTS_EVENT_TYPE);
    assert.equal(first.event.data.featureId, BILLING_ENTITLEMENTS_FEATURE_ID);

    const replay = await service.createEntitlement({
      teamId: "team_alpha",
      idempotencyKey: "idem_unique_1",
      planTier: "pro",
      meterKey: "documents.published",
      quotaLimit: 500,
      usedUnits: 10,
      periodStart: "2026-12-01T00:00:00.000Z",
      periodEnd: "2027-01-01T00:00:00.000Z",
      createdByUserId: "user_1",
    });

    assert.equal(replay.created, false);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, first.record.id);
  });

  it("enforces optimistic locking (409) and strict tenant isolation", async () => {
    const { repo } = createTestRepoDouble();
    const service = new BillingEntitlementsService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });

    const { record } = await service.createEntitlement({
      teamId: "team_a",
      idempotencyKey: "idem_lock_1",
      meterKey: "api.calls",
      quotaLimit: 1000,
      usedUnits: 100,
      periodStart: "2026-12-01T00:00:00.000Z",
      periodEnd: "2027-01-01T00:00:00.000Z",
      createdByUserId: "u1",
    });

    const updated = await service.updateEntitlement({
      id: record.id,
      teamId: "team_a",
      expectedVersion: 1,
      incrementUnits: 25,
      updatedByUserId: "u1",
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.usedUnits, 125);
    assert.equal(updated.event.data.action, "usage_recorded");

    await assert.rejects(
      () =>
        service.updateEntitlement({
          id: record.id,
          teamId: "team_a",
          expectedVersion: 1,
          incrementUnits: 10,
          updatedByUserId: "u1",
        }),
      (err: unknown) =>
        err instanceof BillingEntitlementServiceError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );

    await assert.rejects(
      () =>
        service.updateEntitlement({
          id: record.id,
          teamId: "team_b",
          expectedVersion: 2,
          incrementUnits: 10,
          updatedByUserId: "u2",
        }),
      (err: unknown) =>
        err instanceof BillingEntitlementServiceError && err.httpStatus === 404,
    );
  });

  it("enforces token-bucket rate limiting (429) and sliding-window circuit breaker (5 fails / 30s -> 503)", async () => {
    const { repo } = createTestRepoDouble();
    const rateLimiter = new TenantTokenBucketRateLimiter(2, 0.1);
    const service = new BillingEntitlementsService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
      rateLimiter,
      now: () => 1_700_000_000_000,
    });

    await service.listEntitlements({ teamId: "team_rl" });
    await service.listEntitlements({ teamId: "team_rl" });

    await assert.rejects(
      () => service.listEntitlements({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof BillingEntitlementServiceError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMITED",
    );

    const failingRepo: BillingEntitlementsRepository = {
      ...repo,
      async list() {
        throw new Error("Simulated Postgres timeout");
      },
    };
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    let currentMs = 1_700_000_000_000;
    const breakerService = new BillingEntitlementsService({
      repository: failingRepo,
      signingSecret: TEST_SIGNING_SECRET,
      circuitBreaker: breaker,
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      now: () => currentMs,
    });

    for (let i = 0; i < 5; i += 1) {
      currentMs += 1000;
      await assert.rejects(
        () => breakerService.listEntitlements({ teamId: "team_cb" }),
        /Simulated Postgres timeout/,
      );
    }

    await assert.rejects(
      () => breakerService.listEntitlements({ teamId: "team_cb" }),
      (err: unknown) =>
        err instanceof BillingEntitlementServiceError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN" &&
        err.details?.degraded === true,
    );
  });
});

describe("R35-F20 Billing Entitlements — Mock Prisma Repository Adapter", () => {
  it("delegates create, findUnique, list, updateMany, and deleteMany to prisma.billingEntitlement", async () => {
    const calls: Array<{ method: string; args: unknown }> = [];
    const baseRow: PrismaBillingEntitlementRow = {
      id: "ent_prisma_1",
      teamId: "team_p1",
      idempotencyKey: "idem_p1",
      planTier: "enterprise",
      meterKey: "documents.signed",
      quotaLimit: 5000,
      usedUnits: 120,
      periodStart: new Date("2026-12-01T00:00:00.000Z"),
      periodEnd: new Date("2027-01-01T00:00:00.000Z"),
      status: "ACTIVE",
      version: 1,
      auditChecksum: "d".repeat(64),
      payloadJson: { stripeCustomerId: "cus_123" },
      createdByUserId: "user_p1",
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    };

    const delegate: PrismaBillingEntitlementDelegate = {
      async findFirst(args) {
        calls.push({ method: "findFirst", args });
        return { ...baseRow, version: 2, usedUnits: 150 };
      },
      async findUnique(args) {
        calls.push({ method: "findUnique", args });
        return baseRow;
      },
      async findMany(args) {
        calls.push({ method: "findMany", args });
        return [baseRow];
      },
      async count(args) {
        calls.push({ method: "count", args });
        return 1;
      },
      async create(args) {
        calls.push({ method: "create", args });
        return baseRow;
      },
      async updateMany(args) {
        calls.push({ method: "updateMany", args });
        return { count: 1 };
      },
      async deleteMany(args) {
        calls.push({ method: "deleteMany", args });
        return { count: 1 };
      },
    };

    const repository = new PrismaBillingEntitlementsRepository(async () => ({
      billingEntitlement: delegate,
    }));

    const created = await repository.create({
      teamId: "team_p1",
      idempotencyKey: "idem_p1",
      planTier: "enterprise",
      meterKey: "documents.signed",
      quotaLimit: 5000,
      usedUnits: 120,
      periodStart: new Date("2026-12-01T00:00:00.000Z"),
      periodEnd: new Date("2027-01-01T00:00:00.000Z"),
      status: "ACTIVE",
      version: 1,
      auditChecksum: "d".repeat(64),
      payloadJson: { stripeCustomerId: "cus_123" },
      createdByUserId: "user_p1",
    });
    assert.equal(created.id, "ent_prisma_1");

    const byKey = await repository.findByIdempotencyKey("team_p1", "idem_p1");
    assert.equal(byKey?.idempotencyKey, "idem_p1");

    const listed = await repository.list({ teamId: "team_p1", limit: 20 });
    assert.equal(listed.total, 1);
    assert.equal(listed.items.length, 1);

    const updated = await repository.updateOptimistic({
      id: "ent_prisma_1",
      teamId: "team_p1",
      expectedVersion: 1,
      nextVersion: 2,
      planTier: "enterprise",
      quotaLimit: 5000,
      usedUnits: 150,
      periodStart: new Date("2026-12-01T00:00:00.000Z"),
      periodEnd: new Date("2027-01-01T00:00:00.000Z"),
      status: "ACTIVE",
      auditChecksum: "e".repeat(64),
      payloadJson: { stripeCustomerId: "cus_123" },
    });
    assert.equal(updated?.version, 2);

    const deleted = await repository.deleteById("team_p1", "ent_prisma_1", 2);
    assert.equal(deleted, true);

    assert.deepEqual(
      calls.map((c) => c.method),
      [
        "create",
        "findUnique",
        "findMany",
        "count",
        "updateMany",
        "findFirst",
        "deleteMany",
      ],
    );
  });
});

describe("R35-F20 Billing Entitlements — Route Handlers (200/201/400/401/403/409/429 & Cache-Control: no-store)", () => {
  it("handles full CRUD lifecycle, auth guards, conflict, rate limiting, and Cache-Control: no-store", async () => {
    const { repo } = createTestRepoDouble();
    const service = new BillingEntitlementsService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(10, 1),
    });

    const handlers = createBillingEntitlementsHandlers({
      service,
      authDeps: makeAuthDeps(),
    });

    // 401 Unauthenticated
    const unauthHandlers = createBillingEntitlementsHandlers({
      service,
      authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
    });
    const res401 = await unauthHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/billing-entitlements?teamId=team_h1",
      ),
    );
    assert.equal(res401.status, 401);
    assert.equal(res401.headers.get("cache-control"), "no-store");

    // 403 Spoofed x-tenant-id header rejected
    const res403Spoof = await handlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/billing-entitlements?teamId=team_h1",
        {
          headers: { "x-tenant-id": "team_evil" },
        },
      ),
    );
    assert.equal(res403Spoof.status, 403);
    assert.equal(res403Spoof.headers.get("cache-control"), "no-store");

    // 400 Validation error (periodEnd <= periodStart)
    const res400 = await handlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/billing-entitlements",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_h1",
            idempotencyKey: "idem_bad_period",
            meterKey: "documents.published",
            periodStart: "2026-12-31T00:00:00.000Z",
            periodEnd: "2026-12-01T00:00:00.000Z",
          }),
        },
      ),
    );
    assert.equal(res400.status, 400);
    assert.equal(res400.headers.get("cache-control"), "no-store");

    // 201 Created
    const res201 = await handlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/billing-entitlements",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "idem_route_1",
          },
          body: JSON.stringify({
            teamId: "team_h1",
            planTier: "pro",
            meterKey: "documents.published",
            quotaLimit: 500,
            usedUnits: 50,
            periodStart: "2026-12-01T00:00:00.000Z",
            periodEnd: "2027-01-01T00:00:00.000Z",
          }),
        },
      ),
    );
    assert.equal(res201.status, 201);
    assert.equal(res201.headers.get("cache-control"), "no-store");
    const createdBody = (await res201.json()) as {
      item: BillingEntitlementRecord;
    };
    const entitlementId = createdBody.item.id;

    // 200 GET list with aggregates
    const res200List = await handlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/billing-entitlements?teamId=team_h1",
      ),
    );
    assert.equal(res200List.status, 200);
    assert.equal(res200List.headers.get("cache-control"), "no-store");
    const listBody = (await res200List.json()) as {
      items: BillingEntitlementRecord[];
      aggregates: Array<{ meterKey: string; totalUsedUnits: number }>;
    };
    assert.equal(listBody.items.length, 1);
    assert.equal(listBody.aggregates[0].totalUsedUnits, 50);

    // 200 PATCH usage increment
    const res200Patch = await handlers.PATCH(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/billing-entitlements",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: entitlementId,
            teamId: "team_h1",
            expectedVersion: 1,
            incrementUnits: 30,
          }),
        },
      ),
    );
    assert.equal(res200Patch.status, 200);
    assert.equal(res200Patch.headers.get("cache-control"), "no-store");

    // 409 Conflict on stale expectedVersion
    const res409 = await handlers.PATCH(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/billing-entitlements",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: entitlementId,
            teamId: "team_h1",
            expectedVersion: 1,
            incrementUnits: 10,
          }),
        },
      ),
    );
    assert.equal(res409.status, 409);
    assert.equal(res409.headers.get("cache-control"), "no-store");

    // 403 Insufficient role on DELETE (MEMBER cannot delete)
    const memberHandlers = createBillingEntitlementsHandlers({
      service,
      authDeps: makeAuthDeps({
        findUserTeamMembership: async () => ({
          role: "MEMBER",
          status: "ACTIVE",
          blockedAt: null,
        }),
      }),
    });
    const res403Role = await memberHandlers.DELETE(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/billing-entitlements?teamId=team_h1&id=${entitlementId}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(res403Role.status, 403);
    assert.equal(res403Role.headers.get("cache-control"), "no-store");

    // 200 DELETE as ADMIN
    const res200Delete = await handlers.DELETE(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/billing-entitlements?teamId=team_h1&id=${entitlementId}&expectedVersion=2`,
        { method: "DELETE" },
      ),
    );
    assert.equal(res200Delete.status, 200);
    assert.equal(res200Delete.headers.get("cache-control"), "no-store");

    // 429 Rate limited
    const tightService = new BillingEntitlementsService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.01),
      now: () => 1_700_000_000_000,
    });
    const tightHandlers = createBillingEntitlementsHandlers({
      service: tightService,
      authDeps: makeAuthDeps(),
    });
    const firstOk = await tightHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/billing-entitlements?teamId=team_rl_route",
      ),
    );
    assert.equal(firstOk.status, 200);

    const res429 = await tightHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/billing-entitlements?teamId=team_rl_route",
      ),
    );
    assert.equal(res429.status, 429);
    assert.equal(res429.headers.get("cache-control"), "no-store");
    assert.ok(res429.headers.get("retry-after"));
  });
});
