import assert from "node:assert/strict";
import test from "node:test";

import { createPortfolioBenchmarkHandlers } from "../../../app/api/v2/docusend_papermaker/portfolio-benchmark/handlers";
import {
  EnvConfigError,
  InMemoryPortfolioBenchmarkRepository,
  K_ANONYMITY_MIN,
  PortfolioBenchmarkService,
  PrismaPortfolioBenchmarkRepository,
  resolveSigningSecret,
  verifyHmacHex,
} from "../index";

const TEST_SECRET = "test-portfolio-benchmark-secret-key-2026-01";

function createAuthStub(overrides?: {
  userId?: string | null;
  role?: string;
  status?: string;
  teamId?: string;
}) {
  return {
    getSessionUserId: async () =>
      overrides && "userId" in overrides
        ? (overrides.userId ?? null)
        : "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_userId: string, teamId: string) => {
      if (overrides?.teamId && overrides.teamId !== teamId) {
        return null;
      }
      return {
        role: overrides?.role ?? "ADMIN",
        status: overrides?.status ?? "ACTIVE",
        blockedAt: null,
      };
    },
  };
}

function makeService(options?: {
  repo?: InMemoryPortfolioBenchmarkRepository;
  secretProvider?: () => string;
  rateLimitCapacity?: number;
  rateLimitRefillPerSecond?: number;
  circuitBreakerFailureThreshold?: number;
}) {
  const repo = options?.repo ?? new InMemoryPortfolioBenchmarkRepository();
  const service = new PortfolioBenchmarkService({
    repository: repo,
    secretProvider: options?.secretProvider ?? (() => TEST_SECRET),
    rateLimitCapacity: options?.rateLimitCapacity ?? 50,
    rateLimitRefillPerSecond: options?.rateLimitRefillPerSecond ?? 50,
    circuitBreakerFailureThreshold:
      options?.circuitBreakerFailureThreshold ?? 5,
  });
  return { repo, service };
}

test("PrismaPortfolioBenchmarkRepository exposes production CRUD methods", () => {
  const repo = new PrismaPortfolioBenchmarkRepository();
  assert.equal(typeof repo.createCohort, "function");
  assert.equal(typeof repo.findCohortById, "function");
  assert.equal(typeof repo.findCohortByIdempotencyKey, "function");
  assert.equal(typeof repo.listCohorts, "function");
  assert.equal(typeof repo.updateCohort, "function");
  assert.equal(typeof repo.deleteCohortCascade, "function");
  assert.equal(typeof repo.recordUsageEvent, "function");
  assert.equal(typeof repo.listUsageEvents, "function");
});

test("resolveSigningSecret fails closed with EnvConfigError when unset", () => {
  assert.throws(
    () =>
      resolveSigningSecret(
        [
          "PORTFOLIO_BENCHMARK_SECRET",
          "DOCUSEND_SIGNING_SECRET",
          "NEXTAUTH_SECRET",
        ],
        { NODE_ENV: "test" },
      ),
    (err: unknown) => {
      assert.ok(err instanceof EnvConfigError);
      assert.equal(err.httpStatus, 500);
      assert.equal(err.code, "ENV_CONFIG_ERROR");
      return true;
    },
  );
});

test("handlers return 401 when unauthenticated and 403 for insufficient role or spoofed headers", async () => {
  const { service } = makeService();
  const unauthHandlers = createPortfolioBenchmarkHandlers({
    service,
    authDeps: createAuthStub({ userId: null }),
  });

  const unauthRes = await unauthHandlers.GET(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark?teamId=team_1",
    ),
  );
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.headers.get("cache-control"), "no-store");

  const memberHandlers = createPortfolioBenchmarkHandlers({
    service,
    authDeps: createAuthStub({ role: "MEMBER" }),
  });
  const forbiddenRes = await memberHandlers.POST(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          cohortName: "Forbidden Publish",
          fundingStage: "SEED",
          sector: "FINTECH",
          sampleSizeK: 25,
          medianSlideCount: 15,
          medianDwellSeconds: 210,
          p75DwellSeconds: 300,
          closeRatePct: 20,
        }),
      },
    ),
  );
  assert.equal(forbiddenRes.status, 403);

  const spoofedRes = await memberHandlers.GET(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark?teamId=team_1",
      {
        headers: { "x-tenant-id": "team_evil" },
      },
    ),
  );
  assert.equal(spoofedRes.status, 403);
});

test("handlers return 400 on Zod validation failure", async () => {
  const { service } = makeService();
  const handlers = createPortfolioBenchmarkHandlers({
    service,
    authDeps: createAuthStub({ role: "ADMIN" }),
  });

  const res = await handlers.POST(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          cohortName: "",
          fundingStage: "INVALID_STAGE",
          sector: "SAAS",
          sampleSizeK: 25,
        }),
      },
    ),
  );
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, "VALIDATION_ERROR");
});

test("strict k-anonymity rejects cohorts with sampleSizeK < 20 with 422", async () => {
  const { service } = makeService();
  const handlers = createPortfolioBenchmarkHandlers({
    service,
    authDeps: createAuthStub({ role: "ADMIN" }),
  });

  const res = await handlers.POST(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          cohortName: "Small Cohort",
          fundingStage: "SERIES_A",
          sector: "AI",
          sampleSizeK: K_ANONYMITY_MIN - 1,
          medianSlideCount: 18,
          medianDwellSeconds: 260,
          p75DwellSeconds: 360,
          closeRatePct: 24,
        }),
      },
    ),
  );
  assert.equal(res.status, 422);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, "K_ANONYMITY_VIOLATION");
});

test("stratified cohort creation, R38 comparison, idempotency, 409 lock, and cascading delete", async () => {
  const { service, repo } = makeService();
  const handlers = createPortfolioBenchmarkHandlers({
    service,
    authDeps: createAuthStub({ role: "ADMIN" }),
  });

  const createPayload = {
    teamId: "team_1",
    cohortName: "Series A SaaS Q4",
    fundingStage: "SERIES_A",
    sector: "saas",
    sampleSizeK: 28,
    medianSlideCount: 19,
    medianDwellSeconds: 300,
    p75DwellSeconds: 420,
    closeRatePct: 28.5,
    idempotencyKey: "idem-cohort-001",
  };

  const firstRes = await handlers.POST(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(createPayload),
      },
    ),
  );
  assert.equal(firstRes.status, 201);
  const firstBody = (await firstRes.json()) as {
    cohort: {
      id: string;
      sector: string;
      version: number;
      cohortDigestHex: string;
      benchmarkMetricsJson: {
        baselineRef: string;
        dwellDeltaVsClosedSeconds: number;
        sampleBiasGuard: string;
      };
    };
    deduplicated: boolean;
  };
  assert.equal(firstBody.deduplicated, false);
  assert.equal(firstBody.cohort.sector, "SAAS");
  assert.equal(firstBody.cohort.benchmarkMetricsJson.baselineRef, "R38");
  assert.equal(
    firstBody.cohort.benchmarkMetricsJson.dwellDeltaVsClosedSeconds,
    40,
  );
  assert.equal(
    firstBody.cohort.benchmarkMetricsJson.sampleBiasGuard,
    "STRATIFIED_OK",
  );
  assert.equal(firstBody.cohort.cohortDigestHex.length, 64);

  // Idempotent replay
  const replayRes = await handlers.POST(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(createPayload),
      },
    ),
  );
  assert.equal(replayRes.status, 200);
  const replayBody = (await replayRes.json()) as {
    cohort: { id: string };
    deduplicated: boolean;
  };
  assert.equal(replayBody.deduplicated, true);
  assert.equal(replayBody.cohort.id, firstBody.cohort.id);

  // Room comparison
  const compareRes = await handlers.POST(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "compare",
          teamId: "team_1",
          cohortId: firstBody.cohort.id,
          roomSlideCount: 18,
          roomMedianDwellSeconds: 420,
        }),
      },
    ),
  );
  assert.equal(compareRes.status, 200);
  const compareBody = (await compareRes.json()) as {
    comparison: {
      estimatedDwellPercentile: number;
      dwellDeltaVsClosedDealsSeconds: number;
      signal: string;
    };
  };
  assert.equal(compareBody.comparison.estimatedDwellPercentile, 75);
  assert.equal(compareBody.comparison.dwellDeltaVsClosedDealsSeconds, 160);
  assert.equal(compareBody.comparison.signal, "OUTPERFORMING");

  // Optimistic lock mismatch -> 409
  const conflictRes = await handlers.PATCH(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          id: firstBody.cohort.id,
          expectedVersion: 99,
          sampleSizeK: 30,
        }),
      },
    ),
  );
  assert.equal(conflictRes.status, 409);

  // Valid update increments version
  const updateRes = await handlers.PATCH(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          id: firstBody.cohort.id,
          expectedVersion: 1,
          sampleSizeK: 32,
        }),
      },
    ),
  );
  assert.equal(updateRes.status, 200);
  const updateBody = (await updateRes.json()) as {
    cohort: { version: number };
  };
  assert.equal(updateBody.cohort.version, 2);

  // Cascading delete removes cohort & its linked usage events (prevents resurrection)
  const beforeEvents = await repo.listUsageEvents(
    "team_1",
    firstBody.cohort.id,
  );
  assert.ok(beforeEvents.length >= 2);

  const deleteRes = await handlers.DELETE(
    new Request(
      `https://example.test/api/v2/docusend_papermaker/portfolio-benchmark?teamId=team_1&id=${firstBody.cohort.id}`,
      { method: "DELETE" },
    ),
  );
  assert.equal(deleteRes.status, 200);
  assert.equal(await repo.findCohortById("team_1", firstBody.cohort.id), null);
  assert.equal(
    (await repo.listUsageEvents("team_1", firstBody.cohort.id)).length,
    0,
  );
});

test("rate limiter returns 429 and circuit breaker opens with 503 after 5 failures", async () => {
  const { service: rlService } = makeService({
    rateLimitCapacity: 1,
    rateLimitRefillPerSecond: 0,
  });
  const rlHandlers = createPortfolioBenchmarkHandlers({
    service: rlService,
    authDeps: createAuthStub({ role: "ADMIN" }),
  });

  const okRes = await rlHandlers.GET(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark?teamId=team_rl",
    ),
  );
  assert.equal(okRes.status, 200);

  const limitedRes = await rlHandlers.GET(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark?teamId=team_rl",
    ),
  );
  assert.equal(limitedRes.status, 429);

  // Circuit breaker test with failing repository
  const failingRepo = new InMemoryPortfolioBenchmarkRepository();
  failingRepo.listCohorts = async () => {
    throw new Error("Simulated DB outage");
  };
  const cbService = new PortfolioBenchmarkService({
    repository: failingRepo,
    secretProvider: () => TEST_SECRET,
    circuitBreakerFailureThreshold: 5,
    rateLimitCapacity: 100,
    rateLimitRefillPerSecond: 100,
  });
  const cbHandlers = createPortfolioBenchmarkHandlers({
    service: cbService,
    authDeps: createAuthStub({ role: "ADMIN" }),
  });

  for (let i = 0; i < 5; i += 1) {
    const res = await cbHandlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark?teamId=team_cb",
      ),
    );
    assert.equal(res.status, 500);
  }
  assert.equal(cbService.isTenantDegraded("team_cb"), true);

  const openRes = await cbHandlers.GET(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark?teamId=team_cb",
    ),
  );
  assert.equal(openRes.status, 503);
});

test("missing secret surfaces HTTP 500 EnvConfigError through handlers", async () => {
  const { service } = makeService({
    secretProvider: () => {
      throw new EnvConfigError("Missing PORTFOLIO_BENCHMARK_SECRET");
    },
  });
  const handlers = createPortfolioBenchmarkHandlers({
    service,
    authDeps: createAuthStub({ role: "ADMIN" }),
  });

  const res = await handlers.GET(
    new Request(
      "https://example.test/api/v2/docusend_papermaker/portfolio-benchmark?teamId=team_1",
    ),
  );
  assert.equal(res.status, 500);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, "ENV_CONFIG_ERROR");
});

test("verifyHmacHex validates constant-time HMAC signatures", () => {
  assert.equal(verifyHmacHex("payload", "deadbeef", TEST_SECRET), false);
});
