import { createMetricDriftHandlers } from "@/app/api/v2/docusend_papermaker/metric-drift-scanner/handlers";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  type CreateMetricDriftScanData,
  EVENT_TYPE,
  type ListMetricDriftScansFilters,
  type MetricDriftScanRecord,
  type MetricDriftScannerRepository,
  MetricDriftScannerService,
  MetricDriftServiceError,
  type UpdateMetricDriftScanParams,
  calculateNormalizedVariance,
  classifyVarianceStatus,
  computeAuditChecksum,
  normalizeMetricObservation,
  verifyAuditChecksum,
} from "@/lib/metric-drift-scanner";

const TEST_SIGNING_SECRET = "test-signing-secret-r35-f44-abcdef123456";

class InMemoryMetricDriftRepository implements MetricDriftScannerRepository {
  public readonly records = new Map<string, MetricDriftScanRecord>();
  public readonly calls: string[] = [];
  private seq = 1;

  async findById(
    teamId: string,
    id: string,
  ): Promise<MetricDriftScanRecord | null> {
    this.calls.push(`findById:${teamId}:${id}`);
    const row = this.records.get(id);
    if (!row || row.teamId !== teamId) return null;
    return row;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<MetricDriftScanRecord | null> {
    this.calls.push(`findByIdempotencyKey:${teamId}:${idempotencyKey}`);
    for (const row of this.records.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return row;
      }
    }
    return null;
  }

  async listByTeam(
    teamId: string,
    filters: ListMetricDriftScansFilters = {},
  ): Promise<MetricDriftScanRecord[]> {
    this.calls.push(`listByTeam:${teamId}`);
    const items = Array.from(this.records.values()).filter((row) => {
      if (row.teamId !== teamId) return false;
      if (filters.metricName && row.metricName !== filters.metricName) {
        return false;
      }
      if (filters.status && row.status !== filters.status) return false;
      return true;
    });
    return items.slice(0, filters.limit ?? 50);
  }

  async create(
    data: CreateMetricDriftScanData,
  ): Promise<MetricDriftScanRecord> {
    this.calls.push(`create:${data.teamId}:${data.idempotencyKey}`);
    const now = new Date("2026-12-19T00:00:00.000Z");
    const record: MetricDriftScanRecord = {
      id: `scan_${this.seq++}`,
      ...data,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return record;
  }

  async updateWithOptimisticLock(
    params: UpdateMetricDriftScanParams,
  ): Promise<MetricDriftScanRecord | null> {
    this.calls.push(
      `updateWithOptimisticLock:${params.teamId}:${params.id}:v${params.expectedVersion}`,
    );
    const existing = this.records.get(params.id);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: MetricDriftScanRecord = {
      ...existing,
      status: params.status,
      version: params.expectedVersion + 1,
      auditChecksum: params.auditChecksum,
      payloadJson: params.payloadJson,
      updatedAt: new Date("2026-12-19T00:05:00.000Z"),
    };
    this.records.set(updated.id, updated);
    return updated;
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    this.calls.push(`deleteById:${teamId}:${id}`);
    const existing = this.records.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    this.records.delete(id);
    return true;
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

describe("R35-F44 normalization & variance classification", () => {
  it("normalizes different currencies and periods to annual USD and flags >5% as CONTRADICTION", () => {
    const source = normalizeMetricObservation({
      value: 100_000,
      currency: "USD",
      period: "MONTHLY",
    });
    const comparison = normalizeMetricObservation({
      value: 350_000,
      currency: "EUR",
      period: "QUARTERLY",
    });

    assert.equal(source.normalizedValueUsdAnnual, 1_200_000);
    assert.equal(comparison.normalizedValueUsdAnnual, 1_512_000);

    const { variancePct, normalizedDeltaUsdAnnual } =
      calculateNormalizedVariance(source, comparison);
    assert.equal(normalizedDeltaUsdAnnual, 312_000);
    assert.equal(variancePct, 26);
    assert.equal(classifyVarianceStatus(variancePct), "CONTRADICTION");
  });

  it("classifies variances <=5% as CONSISTENT", () => {
    const source = normalizeMetricObservation({
      value: 1_000_000,
      currency: "USD",
      period: "ANNUAL",
    });
    const comparison = normalizeMetricObservation({
      value: 1_040_000,
      currency: "USD",
      period: "ANNUAL",
    });
    const { variancePct } = calculateNormalizedVariance(source, comparison);
    assert.equal(variancePct, 4);
    assert.equal(classifyVarianceStatus(variancePct), "CONSISTENT");
  });

  it("handles zero baseline deterministically", () => {
    const zero = normalizeMetricObservation({
      value: 0,
      currency: "USD",
      period: "ANNUAL",
    });
    const nonzero = normalizeMetricObservation({
      value: 100,
      currency: "USD",
      period: "ANNUAL",
    });
    assert.equal(calculateNormalizedVariance(zero, zero).variancePct, 0);
    assert.equal(calculateNormalizedVariance(zero, nonzero).variancePct, 100);
  });
});

describe("R35-F44 crypto checksum integrity", () => {
  it("computes and verifies deterministic HMAC-SHA256 checksums and rejects tampering", () => {
    const source = normalizeMetricObservation({
      value: 500_000,
      currency: "GBP",
      period: "ANNUAL",
    });
    const comparison = normalizeMetricObservation({
      value: 600_000,
      currency: "USD",
      period: "ANNUAL",
    });
    const input = {
      teamId: "team_a",
      idempotencyKey: "idem_1",
      metricName: "Gross Margin",
      sourceDocId: "doc_1",
      comparisonDocId: "doc_2",
      variancePct: 5.51,
      status: "CONTRADICTION" as const,
      version: 1,
      payloadJson: {
        sourceObservation: source,
        comparisonObservation: comparison,
        thresholdPct: 5,
        normalizedDeltaUsdAnnual: -35000,
      },
      createdByUserId: "user_1",
    };

    const checksum = computeAuditChecksum(input, TEST_SIGNING_SECRET);
    assert.equal(checksum.length, 64);
    assert.equal(
      verifyAuditChecksum(input, checksum, TEST_SIGNING_SECRET),
      true,
    );
    assert.equal(
      verifyAuditChecksum(
        { ...input, variancePct: 0.01 },
        checksum,
        TEST_SIGNING_SECRET,
      ),
      false,
    );
  });

  it("fails closed when signing secret env vars are absent", () => {
    const prev1 = process.env.DOCUSEND_METRIC_DRIFT_SECRET;
    const prev2 = process.env.DOCUSEND_SIGNING_SECRET;
    const prev3 = process.env.NEXTAUTH_SECRET;
    delete process.env.DOCUSEND_METRIC_DRIFT_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    try {
      assert.throws(
        () =>
          computeAuditChecksum({
            teamId: "team_a",
            idempotencyKey: "idem_missing",
            metricName: "ARR",
            sourceDocId: "doc_1",
            comparisonDocId: "doc_2",
            variancePct: 10,
            status: "CONTRADICTION",
            version: 1,
            payloadJson: {
              sourceObservation: normalizeMetricObservation({
                value: 100,
                currency: "USD",
                period: "ANNUAL",
              }),
              comparisonObservation: normalizeMetricObservation({
                value: 110,
                currency: "USD",
                period: "ANNUAL",
              }),
              thresholdPct: 5,
              normalizedDeltaUsdAnnual: 10,
            },
            createdByUserId: "user_1",
          }),
        (err: unknown) => err instanceof EnvConfigError,
      );
    } finally {
      if (prev1 !== undefined) process.env.DOCUSEND_METRIC_DRIFT_SECRET = prev1;
      if (prev2 !== undefined) process.env.DOCUSEND_SIGNING_SECRET = prev2;
      if (prev3 !== undefined) process.env.NEXTAUTH_SECRET = prev3;
    }
  });
});

describe("R35-F44 service resilience, idempotency, locking & tenant isolation", () => {
  it("deduplicates idempotent creates and emits CloudEvents 1.0", async () => {
    const repo = new InMemoryMetricDriftRepository();
    const service = new MetricDriftScannerService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });

    const input = {
      teamId: "team_alpha",
      idempotencyKey: "idem_dup_1",
      metricName: "Revenue",
      sourceDocId: "doc_s",
      comparisonDocId: "doc_c",
      sourceObservation: {
        value: 1_000_000,
        currency: "USD" as const,
        period: "ANNUAL" as const,
      },
      comparisonObservation: {
        value: 1_200_000,
        currency: "USD" as const,
        period: "ANNUAL" as const,
      },
    };

    const first = await service.createScan(input, "user_1");
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.scan.status, "CONTRADICTION");
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, EVENT_TYPE);

    const second = await service.createScan(input, "user_1");
    assert.equal(second.idempotentReplay, true);
    assert.equal(second.scan.id, first.scan.id);
    assert.equal(repo.records.size, 1);
  });

  it("enforces optimistic locking (409) and tenant isolation", async () => {
    const repo = new InMemoryMetricDriftRepository();
    const service = new MetricDriftScannerService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });

    const created = await service.createScan(
      {
        teamId: "team_a",
        idempotencyKey: "idem_lock",
        metricName: "EBITDA",
        sourceDocId: "doc_1",
        comparisonDocId: "doc_2",
        sourceObservation: {
          value: 200_000,
          currency: "USD",
          period: "ANNUAL",
        },
        comparisonObservation: {
          value: 250_000,
          currency: "USD",
          period: "ANNUAL",
        },
      },
      "user_a",
    );

    const updated = await service.updateScanStatus(
      {
        teamId: "team_a",
        id: created.scan.id,
        expectedVersion: 1,
        status: "REVIEWED",
      },
      "user_a",
    );
    assert.equal(updated.scan.version, 2);
    assert.equal(updated.scan.status, "REVIEWED");

    await assert.rejects(
      () =>
        service.updateScanStatus(
          {
            teamId: "team_a",
            id: created.scan.id,
            expectedVersion: 1,
            status: "CONSISTENT",
          },
          "user_a",
        ),
      (err: unknown) =>
        err instanceof MetricDriftServiceError && err.httpStatus === 409,
    );

    // Cross-tenant isolation
    const listB = await service.listScans({ teamId: "team_b" });
    assert.equal(listB.count, 0);

    await assert.rejects(
      () =>
        service.updateScanStatus(
          {
            teamId: "team_b",
            id: created.scan.id,
            expectedVersion: 2,
            status: "CONSISTENT",
          },
          "user_b",
        ),
      (err: unknown) =>
        err instanceof MetricDriftServiceError && err.httpStatus === 404,
    );

    await assert.rejects(
      () =>
        service.deleteScan({ teamId: "team_b", id: created.scan.id }, "user_b"),
      (err: unknown) =>
        err instanceof MetricDriftServiceError && err.httpStatus === 404,
    );
  });

  it("opens sliding-window circuit breaker after 5 failures and returns DEGRADED scan", async () => {
    let nowMs = 1_000_000;
    const failingRepo: MetricDriftScannerRepository = {
      async findById() {
        throw new Error("DB down");
      },
      async findByIdempotencyKey() {
        throw new Error("DB down");
      },
      async listByTeam() {
        throw new Error("DB down");
      },
      async create() {
        throw new Error("DB down");
      },
      async updateWithOptimisticLock() {
        throw new Error("DB down");
      },
      async deleteById() {
        throw new Error("DB down");
      },
    };

    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const service = new MetricDriftScannerService({
      repository: failingRepo,
      circuitBreaker: breaker,
      signingSecret: TEST_SIGNING_SECRET,
      now: () => nowMs,
    });

    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() => service.listScans({ teamId: "team_cb" }));
      nowMs += 1_000;
    }

    const degradedList = await service.listScans({ teamId: "team_cb" });
    assert.equal(degradedList.degraded, true);
    assert.equal(degradedList.count, 0);

    const degradedCreate = await service.createScan(
      {
        teamId: "team_cb",
        idempotencyKey: "idem_cb",
        metricName: "Churn",
        sourceDocId: "doc_1",
        comparisonDocId: "doc_2",
        sourceObservation: {
          value: 2,
          currency: "USD",
          period: "ANNUAL",
        },
        comparisonObservation: {
          value: 5,
          currency: "USD",
          period: "ANNUAL",
        },
      },
      "user_1",
    );
    assert.equal(degradedCreate.degraded, true);
    assert.equal(degradedCreate.scan.status, "DEGRADED");
    assert.equal(degradedCreate.event.type, EVENT_TYPE);
  });

  it("enforces token-bucket rate limit with 429", async () => {
    const repo = new InMemoryMetricDriftRepository();
    const limiter = new TenantTokenBucketRateLimiter(1, 0.1);
    const service = new MetricDriftScannerService({
      repository: repo,
      rateLimiter: limiter,
      signingSecret: TEST_SIGNING_SECRET,
      now: () => 10_000,
    });

    await service.listScans({ teamId: "team_rl" });
    await assert.rejects(
      () => service.listScans({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof MetricDriftServiceError &&
        err.httpStatus === 429 &&
        (err.retryAfterSec ?? 0) >= 1,
    );
  });
});

describe("R35-F44 API route handlers", () => {
  it("supports 201 create, 200 idempotent replay, 200 list, 200 patch, 409 conflict, 200 delete with Cache-Control: no-store", async () => {
    const repo = new InMemoryMetricDriftRepository();
    const service = new MetricDriftScannerService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });
    const handlers = createMetricDriftHandlers({
      service,
      authDeps: makeAuthDeps(),
    });

    const createBody = {
      teamId: "team_api",
      idempotencyKey: "idem_api_1",
      metricName: "ARR",
      sourceDocId: "doc_1",
      comparisonDocId: "doc_2",
      sourceObservation: { value: 100, currency: "USD", period: "ANNUAL" },
      comparisonObservation: { value: 120, currency: "USD", period: "ANNUAL" },
    };

    const createRes = await handlers.POST(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/metric-drift-scanner",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(createBody),
        },
      ),
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdJson = (await createRes.json()) as {
      scan: MetricDriftScanRecord;
    };
    assert.equal(createdJson.scan.status, "CONTRADICTION");

    const replayRes = await handlers.POST(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/metric-drift-scanner",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(createBody),
        },
      ),
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.headers.get("cache-control"), "no-store");

    const listRes = await handlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/metric-drift-scanner?teamId=team_api",
      ),
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");
    const listJson = (await listRes.json()) as { count: number };
    assert.equal(listJson.count, 1);

    const patchRes = await handlers.PATCH(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/metric-drift-scanner",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_api",
            id: createdJson.scan.id,
            expectedVersion: 1,
            status: "REVIEWED",
          }),
        },
      ),
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    const conflictRes = await handlers.PATCH(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/metric-drift-scanner",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_api",
            id: createdJson.scan.id,
            expectedVersion: 1,
            status: "CONSISTENT",
          }),
        },
      ),
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    const deleteRes = await handlers.DELETE(
      new Request(
        `https://example.test/api/v2/docusend_papermaker/metric-drift-scanner?teamId=team_api&id=${createdJson.scan.id}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
    assert.ok(repo.calls.some((c) => c.startsWith("create:team_api:")));
    assert.ok(
      repo.calls.some((c) =>
        c.startsWith("updateWithOptimisticLock:team_api:"),
      ),
    );
    assert.ok(repo.calls.some((c) => c.startsWith("deleteById:team_api:")));
  });

  it("returns 400 on invalid payload, 401 when unauthenticated, and 403 on spoofed header or insufficient role", async () => {
    const repo = new InMemoryMetricDriftRepository();
    const service = new MetricDriftScannerService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });

    const authedHandlers = createMetricDriftHandlers({
      service,
      authDeps: makeAuthDeps(),
    });
    const badReqRes = await authedHandlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/metric-drift-scanner",
      ),
    );
    assert.equal(badReqRes.status, 400);
    assert.equal(badReqRes.headers.get("cache-control"), "no-store");

    const spoofRes = await authedHandlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/metric-drift-scanner?teamId=team_api",
        { headers: { "x-tenant-id": "team_other" } },
      ),
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    const unauthHandlers = createMetricDriftHandlers({
      service,
      authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
    });
    const unauthRes = await unauthHandlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/metric-drift-scanner?teamId=team_api",
      ),
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    const memberHandlers = createMetricDriftHandlers({
      service,
      authDeps: makeAuthDeps({
        findUserTeamMembership: async () => ({
          role: "MEMBER",
          status: "ACTIVE",
          blockedAt: null,
        }),
      }),
    });
    const forbiddenRoleRes = await memberHandlers.DELETE(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/metric-drift-scanner?teamId=team_api&id=scan_1",
        { method: "DELETE" },
      ),
    );
    assert.equal(forbiddenRoleRes.status, 403);
    assert.equal(forbiddenRoleRes.headers.get("cache-control"), "no-store");
  });
});
