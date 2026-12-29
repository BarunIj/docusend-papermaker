import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/deal-velocity-predictor/handlers";
import { hashToken } from "@/lib/api/auth/token";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  computeDealVelocityPrediction,
  computePredictionAuditChecksum,
  DEAL_VELOCITY_EVENT_TYPE,
  DealVelocityPredictorError,
  DealVelocityPredictorService,
  resolveDealVelocitySigningSecret,
  verifyPredictionAuditChecksum,
  type CreatePredictionRecordInput,
  type DealVelocityPredictionRecord,
  type DealVelocityPredictorRepository,
  type DealVelocitySignals,
  type ListPredictionsFilter,
  type UpdatePredictionRecordInput,
} from "@/lib/deal-velocity-predictor";

const TEST_SECRET = "test-signing-secret-r35-f49-minimum-length";

function makeInMemoryRepo(): DealVelocityPredictorRepository & {
  records: DealVelocityPredictionRecord[];
  callLog: string[];
} {
  const records: DealVelocityPredictionRecord[] = [];
  const callLog: string[] = [];
  let seq = 1;

  return {
    records,
    callLog,
    async findById(teamId: string, id: string) {
      callLog.push(`findById:${teamId}:${id}`);
      return records.find((r) => r.teamId === teamId && r.id === id) ?? null;
    },
    async findByIdempotencyKey(teamId: string, idempotencyKey: string) {
      callLog.push(`findByIdempotencyKey:${teamId}:${idempotencyKey}`);
      return (
        records.find(
          (r) => r.teamId === teamId && r.idempotencyKey === idempotencyKey,
        ) ?? null
      );
    },
    async list(filter: ListPredictionsFilter) {
      callLog.push(`list:${filter.teamId}`);
      return records
        .filter((r) => r.teamId === filter.teamId)
        .filter((r) => (filter.dealId ? r.dealId === filter.dealId : true))
        .filter((r) => (filter.status ? r.status === filter.status : true))
        .slice(0, filter.limit ?? 50);
    },
    async create(input: CreatePredictionRecordInput) {
      callLog.push(`create:${input.teamId}:${input.idempotencyKey}`);
      const now = new Date();
      const record: DealVelocityPredictionRecord = {
        id: `pred-${seq++}`,
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        dealId: input.dealId,
        closeProbabilityPct: input.closeProbabilityPct,
        estimatedDaysToClose: input.estimatedDaysToClose,
        bayesianPriorUsed: input.bayesianPriorUsed,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
        createdAt: now,
        updatedAt: now,
      };
      records.push(record);
      return record;
    },
    async updateWithOptimisticLock(input: UpdatePredictionRecordInput) {
      callLog.push(
        `update:${input.teamId}:${input.id}:v${input.expectedVersion}`,
      );
      const idx = records.findIndex(
        (r) =>
          r.id === input.id &&
          r.teamId === input.teamId &&
          r.version === input.expectedVersion,
      );
      if (idx === -1) return null;
      const existing = records[idx];
      const next: DealVelocityPredictionRecord = {
        ...existing,
        closeProbabilityPct: input.closeProbabilityPct,
        estimatedDaysToClose: input.estimatedDaysToClose,
        bayesianPriorUsed: input.bayesianPriorUsed,
        status: input.status,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        version: existing.version + 1,
        updatedAt: new Date(),
      };
      records[idx] = next;
      return next;
    },
    async delete(teamId: string, id: string) {
      callLog.push(`delete:${teamId}:${id}`);
      const idx = records.findIndex((r) => r.teamId === teamId && r.id === id);
      if (idx === -1) return false;
      records.splice(idx, 1);
      return true;
    },
  };
}

function makeAuthDeps(overrides?: {
  sessionUserId?: string | null;
  tokenTeamId?: string;
  tokenUserId?: string;
  rawToken?: string;
  role?: string;
  status?: string;
  blockedAt?: Date | null;
}): AuthDependencies {
  const hashed = overrides?.rawToken ? hashToken(overrides.rawToken) : null;
  return {
    async getSessionUserId() {
      return overrides?.sessionUserId ?? null;
    },
    async findRestrictedToken(hashedToken: string) {
      if (hashed && hashedToken === hashed) {
        return {
          teamId: overrides?.tokenTeamId ?? "team-a",
          userId: overrides?.tokenUserId ?? "user-1",
          subjectType: "USER",
          mode: "API",
          expires: null,
        };
      }
      return null;
    },
    async findUserTeamMembership(_userId: string, teamId: string) {
      if (teamId === "team-other") return null;
      return {
        role: overrides?.role ?? "ADMIN",
        status: overrides?.status ?? "ACTIVE",
        blockedAt: overrides?.blockedAt ?? null,
      };
    },
  };
}

const SAMPLE_SIGNALS: DealVelocitySignals = {
  stakeholderCount: 4,
  executiveSponsorEngaged: true,
  legalReviewStarted: true,
  documentViewsCount: 16,
  avgResponseHours: 8,
  redlineRounds: 1,
  historicalSampleSize: 5,
  historicalWinRate: 0.6,
  historicalMedianDaysToClose: 30,
};

describe("R35-F49 Deal Velocity Predictor - Scoring & Bayesian Calibration", () => {
  it("applies Bayesian prior calibration when historicalSampleSize < 10", () => {
    const small = computeDealVelocityPrediction({
      ...SAMPLE_SIGNALS,
      historicalSampleSize: 4,
    });
    assert.equal(small.bayesianPriorUsed, true);
    assert.ok(small.priorWeight > 0);

    const large = computeDealVelocityPrediction({
      ...SAMPLE_SIGNALS,
      historicalSampleSize: 25,
    });
    assert.equal(large.bayesianPriorUsed, false);
    assert.equal(large.priorWeight, 0);
  });

  it("scores deeper multi-stakeholder deals higher than weak single-threaded deals", () => {
    const strong = computeDealVelocityPrediction(SAMPLE_SIGNALS);
    const weak = computeDealVelocityPrediction({
      stakeholderCount: 1,
      executiveSponsorEngaged: false,
      legalReviewStarted: false,
      documentViewsCount: 1,
      avgResponseHours: 96,
      redlineRounds: 6,
      historicalSampleSize: 5,
    });
    assert.ok(strong.survivalScore > weak.survivalScore);
    assert.ok(strong.stakeholderDepthFactor > weak.stakeholderDepthFactor);
    assert.ok(strong.closeProbabilityPct > weak.closeProbabilityPct);
    assert.ok(strong.estimatedDaysToClose < weak.estimatedDaysToClose);
  });
});

describe("R35-F49 Deal Velocity Predictor - HMAC-SHA256 Crypto", () => {
  it("signs and verifies canonical audit checksums and rejects tampered payloads", () => {
    const payload = {
      teamId: "team-a",
      idempotencyKey: "idem-1",
      dealId: "deal-1",
      closeProbabilityPct: 72.5,
      estimatedDaysToClose: 28,
      bayesianPriorUsed: true,
      status: "ACTIVE",
      version: 1,
      payloadJson: { b: 2, a: 1 },
    };
    const checksum = computePredictionAuditChecksum(payload, TEST_SECRET);
    assert.equal(checksum.length, 64);
    assert.equal(
      verifyPredictionAuditChecksum(payload, checksum, TEST_SECRET),
      true,
    );
    assert.equal(
      verifyPredictionAuditChecksum(
        { ...payload, closeProbabilityPct: 99.0 },
        checksum,
        TEST_SECRET,
      ),
      false,
    );
  });

  it("fails closed when no signing secret env var is configured", () => {
    const missingEnvVar = "R35_F49_DEFINITELY_UNSET_SECRET_VAR";
    assert.throws(
      () => resolveDealVelocitySigningSecret([missingEnvVar]),
      (err: unknown) => err instanceof EnvConfigError,
    );
  });
});

describe("R35-F49 Deal Velocity Predictor - Service Resilience & Isolation", () => {
  it("deduplicates idempotent creates, enforces tenant isolation, and emits CloudEvents 1.0", async () => {
    const repo = makeInMemoryRepo();
    const service = new DealVelocityPredictorService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const first = await service.createPrediction({
      teamId: "team-a",
      actorUserId: "user-1",
      input: {
        idempotencyKey: "idem-100",
        dealId: "deal-100",
        signals: SAMPLE_SIGNALS,
      },
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, DEAL_VELOCITY_EVENT_TYPE);

    const second = await service.createPrediction({
      teamId: "team-a",
      actorUserId: "user-1",
      input: {
        idempotencyKey: "idem-100",
        dealId: "deal-100",
        signals: SAMPLE_SIGNALS,
      },
    });
    assert.equal(second.deduplicated, true);
    assert.equal(second.record.id, first.record.id);

    const teamBList = await service.listPredictions({ teamId: "team-b" });
    assert.equal(teamBList.length, 0);
  });

  it("enforces optimistic locking (409), rate limiting (429), and circuit breaker degradation", async () => {
    const repo = makeInMemoryRepo();
    const limiter = new TenantTokenBucketRateLimiter(1, 0);
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);

    const service = new DealVelocityPredictorService({
      repository: repo,
      rateLimiter: limiter,
      circuitBreaker: breaker,
      signingSecret: TEST_SECRET,
    });

    const created = await service.createPrediction({
      teamId: "team-rl",
      actorUserId: "user-1",
      input: {
        idempotencyKey: "idem-rl-1",
        dealId: "deal-rl",
        signals: SAMPLE_SIGNALS,
      },
    });
    assert.equal(created.record.version, 1);

    await assert.rejects(
      () => service.listPredictions({ teamId: "team-rl" }),
      (err: unknown) =>
        err instanceof DealVelocityPredictorError && err.httpStatus === 429,
    );

    const lockService = new DealVelocityPredictorService({
      repository: repo,
      circuitBreaker: breaker,
      signingSecret: TEST_SECRET,
    });
    await assert.rejects(
      () =>
        lockService.updatePrediction({
          teamId: "team-rl",
          input: {
            id: created.record.id,
            expectedVersion: 99,
            status: "STALLED",
          },
        }),
      (err: unknown) =>
        err instanceof DealVelocityPredictorError && err.httpStatus === 409,
    );

    for (let i = 0; i < 5; i += 1) {
      breaker.recordFailure("team-cb");
    }
    const degraded = await lockService.createPrediction({
      teamId: "team-cb",
      actorUserId: "user-1",
      input: {
        idempotencyKey: "idem-cb-1",
        dealId: "deal-cb",
        signals: SAMPLE_SIGNALS,
      },
    });
    assert.equal(degraded.degraded, true);
    assert.equal(degraded.record.status, "DEGRADED");
    assert.ok(repo.callLog.length > 0);
  });
});

describe("R35-F49 Deal Velocity Predictor - Route Handlers", () => {
  it("returns 201/200/400/401/403/409 with Cache-Control: no-store", async () => {
    const repo = makeInMemoryRepo();
    const service = new DealVelocityPredictorService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const authDeps = makeAuthDeps({
      sessionUserId: "user-1",
      role: "ADMIN",
    });

    // 401 unauthenticated
    const unauthRes = await handleGet(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/deal-velocity-predictor?teamId=team-a",
      ),
      { service, authDeps: makeAuthDeps({ sessionUserId: null }) },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofRes = await handleGet(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/deal-velocity-predictor?teamId=team-a",
        { headers: { "x-tenant-id": "team-evil" } },
      ),
      { service, authDeps },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 400 validation error
    const badRes = await handlePost(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/deal-velocity-predictor",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ teamId: "team-a" }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 201 created
    const createRes = await handlePost(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/deal-velocity-predictor",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-a",
            idempotencyKey: "http-idem-1",
            dealId: "deal-http-1",
            signals: SAMPLE_SIGNALS,
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      prediction: DealVelocityPredictionRecord;
      event: { type: string };
    };
    assert.equal(createdBody.event.type, DEAL_VELOCITY_EVENT_TYPE);

    // 200 GET list
    const listRes = await handleGet(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/deal-velocity-predictor?teamId=team-a",
      ),
      { service, authDeps },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");
    const listBody = (await listRes.json()) as { count: number };
    assert.equal(listBody.count, 1);

    // 409 optimistic lock conflict
    const conflictRes = await handlePatch(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/deal-velocity-predictor",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-a",
            id: createdBody.prediction.id,
            expectedVersion: 5,
            status: "CLOSED_WON",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 PATCH update
    const patchRes = await handlePatch(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/deal-velocity-predictor",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-a",
            id: createdBody.prediction.id,
            expectedVersion: 1,
            status: "CLOSED_WON",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 200 DELETE
    const delRes = await handleDelete(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/deal-velocity-predictor?teamId=team-a&id=${encodeURIComponent(createdBody.prediction.id)}`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(delRes.status, 200);
    assert.equal(delRes.headers.get("cache-control"), "no-store");
  });
});
