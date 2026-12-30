import {
  handleDeleteTelemetrySlo,
  handleGetTelemetrySlo,
  handlePatchTelemetrySlo,
  handlePostTelemetrySlo,
} from "@/app/api/v2/docusend_papermaker/telemetry-slo/handlers";
import assert from "node:assert/strict";
import test from "node:test";

import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import { signTelemetryChecksum, verifyTelemetryChecksum } from "../crypto";
import {
  type CreateTelemetrySloRepoInput,
  PrismaTelemetrySloRepository,
  type TelemetrySloPrismaClient,
  type TelemetrySloRepository,
  type UpdateTelemetrySloRepoInput,
} from "../repository";
import {
  TELEMETRY_SLO_EVENT_TYPE,
  TelemetrySloService,
  adaptiveHeadTailSample,
} from "../service";
import type { TelemetrySloWindowRecord } from "../types";

function makeAuthDeps(
  role: "MEMBER" | "MANAGER" | "ADMIN" = "ADMIN",
  teamId = "team_alpha",
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_u, t) =>
      t === teamId ? { role, status: "ACTIVE", blockedAt: null } : null,
  };
}

class HarnessTelemetryRepo implements TelemetrySloRepository {
  private readonly store = new Map<string, TelemetrySloWindowRecord>();
  private seq = 1;

  async findByIdempotencyKey(teamId: string, key: string) {
    for (const r of this.store.values()) {
      if (r.teamId === teamId && r.idempotencyKey === key) return r;
    }
    return null;
  }

  async findById(teamId: string, id: string) {
    const r = this.store.get(id);
    return r && r.teamId === teamId ? r : null;
  }

  async list(params: { teamId: string; serviceName?: string; limit: number }) {
    return Array.from(this.store.values())
      .filter(
        (r) =>
          r.teamId === params.teamId &&
          (!params.serviceName || r.serviceName === params.serviceName),
      )
      .slice(0, params.limit);
  }

  async create(input: CreateTelemetrySloRepoInput) {
    const id = `slo_${this.seq++}`;
    const now = new Date();
    const record: TelemetrySloWindowRecord = {
      ...input,
      id,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.store.set(id, record);
    return record;
  }

  async updateOptimistic(input: UpdateTelemetrySloRepoInput) {
    const cur = this.store.get(input.id);
    if (
      !cur ||
      cur.teamId !== input.teamId ||
      cur.version !== input.expectedVersion
    ) {
      return null;
    }
    const next: TelemetrySloWindowRecord = {
      ...cur,
      status: input.status,
      auditChecksum: input.auditChecksum,
      payloadJson: input.payloadJson,
      version: cur.version + 1,
      updatedAt: new Date(),
    };
    this.store.set(input.id, next);
    return next;
  }

  async deleteById(teamId: string, id: string) {
    const cur = this.store.get(id);
    if (!cur || cur.teamId !== teamId) return false;
    this.store.delete(id);
    return true;
  }
}

test("R35-F11 PrismaTelemetrySloRepository delegates exact tenant-scoped Prisma calls", async () => {
  const calls: string[] = [];
  const fakeRecord: TelemetrySloWindowRecord = {
    id: "slo_1",
    teamId: "team_alpha",
    idempotencyKey: "idem_1",
    serviceName: "api",
    windowMinutes: 60,
    totalTraces: 10,
    sampledTraces: 2,
    errorTraces: 1,
    highLatencyCnt: 1,
    p95LatencyMs: 900,
    sloTargetPct: 99.9,
    errorBudgetPct: 0,
    status: "SLO_BREACHED",
    version: 1,
    auditChecksum: "abc",
    payloadJson: {},
    createdByUserId: "user_1",
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockPrisma: TelemetrySloPrismaClient = {
    telemetrySloWindow: {
      findUnique: async (args) => {
        calls.push(`findUnique:${args.where.teamId_idempotencyKey.teamId}`);
        return fakeRecord;
      },
      findFirst: async (args) => {
        calls.push(`findFirst:${String(args.where.teamId)}`);
        return fakeRecord;
      },
      findMany: async (args) => {
        calls.push(`findMany:${String(args.where.teamId)}`);
        return [fakeRecord];
      },
      create: async (args) => {
        calls.push(`create:${String(args.data.teamId)}`);
        return fakeRecord;
      },
      updateMany: async (args) => {
        calls.push(`updateMany:${String(args.where.version)}`);
        return { count: 1 };
      },
      deleteMany: async (args) => {
        calls.push(`deleteMany:${String(args.where.teamId)}`);
        return { count: 1 };
      },
    },
  };

  const repo = new PrismaTelemetrySloRepository(mockPrisma);
  assert.ok(await repo.findByIdempotencyKey("team_alpha", "idem_1"));
  assert.ok(await repo.list({ teamId: "team_alpha", limit: 10 }));
  assert.ok(
    await repo.create({
      teamId: "team_alpha",
      idempotencyKey: "idem_1",
      serviceName: "api",
      windowMinutes: 60,
      totalTraces: 10,
      sampledTraces: 2,
      errorTraces: 1,
      highLatencyCnt: 1,
      p95LatencyMs: 900,
      sloTargetPct: 99.9,
      errorBudgetPct: 0,
      status: "SLO_BREACHED",
      auditChecksum: "abc",
      payloadJson: {},
      createdByUserId: "user_1",
    }),
  );
  assert.ok(
    await repo.updateOptimistic({
      teamId: "team_alpha",
      id: "slo_1",
      expectedVersion: 1,
      status: "ARCHIVED",
      auditChecksum: "def",
      payloadJson: {},
    }),
  );
  assert.equal(await repo.deleteById("team_alpha", "slo_1"), true);
  assert.deepEqual(calls, [
    "findUnique:team_alpha",
    "findMany:team_alpha",
    "create:team_alpha",
    "updateMany:1",
    "findFirst:team_alpha",
    "deleteMany:team_alpha",
  ]);
});

test("R35-F11 adaptive head/tail sampling preserves 100% of error & high-latency traces, HMAC & CloudEvents 1.0", async () => {
  process.env.DOCUSEND_TELEMETRY_SIGNING_SECRET =
    "test-telemetry-secret-123456";
  const sample = adaptiveHeadTailSample(
    [
      { traceId: "t_err", latencyMs: 10, isError: true },
      { traceId: "t_slow", latencyMs: 950, isError: false },
      { traceId: "t_fast", latencyMs: 25, isError: false },
    ],
    0,
    500,
  );
  assert.equal(sample.errorCount, 1);
  assert.equal(sample.highLatencyCount, 1);
  assert.deepEqual(
    sample.sampled.map((t) => t.traceId),
    ["t_err", "t_slow"],
  );

  const sig = signTelemetryChecksum({ a: 1, b: 2 });
  assert.equal(verifyTelemetryChecksum({ b: 2, a: 1 }, sig), true);
  assert.equal(verifyTelemetryChecksum({ a: 1, b: 3 }, sig), false);

  const service = new TelemetrySloService(new HarnessTelemetryRepo());
  const first = await service.ingestWindow({
    teamId: "team_alpha",
    actorUserId: "user_1",
    serviceName: "signet-api",
    windowMinutes: 60,
    sloTargetPct: 99.9,
    headSampleRate: 0.1,
    highLatencyThresholdMs: 500,
    idempotencyKey: "idem_f11_001",
    traces: [{ traceId: "t1", latencyMs: 120, isError: false }],
  });
  assert.equal(first.idempotentReplay, false);
  assert.equal(first.cloudEvent.specversion, "1.0");
  assert.equal(first.cloudEvent.type, TELEMETRY_SLO_EVENT_TYPE);

  const replay = await service.ingestWindow({
    teamId: "team_alpha",
    actorUserId: "user_1",
    serviceName: "signet-api",
    windowMinutes: 60,
    sloTargetPct: 99.9,
    headSampleRate: 0.1,
    highLatencyThresholdMs: 500,
    idempotencyKey: "idem_f11_001",
    traces: [{ traceId: "t1", latencyMs: 120, isError: false }],
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.record.id, first.record.id);
});

test("R35-F11 negative: missing env signing secret fails closed, per-tenant CB & rate limiter", async () => {
  const prevA = process.env.DOCUSEND_TELEMETRY_SIGNING_SECRET;
  const prevB = process.env.DOCUSEND_SIGNING_SECRET;
  const prevC = process.env.NEXTAUTH_SECRET;
  delete process.env.DOCUSEND_TELEMETRY_SIGNING_SECRET;
  delete process.env.DOCUSEND_SIGNING_SECRET;
  delete process.env.NEXTAUTH_SECRET;
  try {
    assert.throws(() => signTelemetryChecksum({ x: 1 }), EnvConfigError);
  } finally {
    if (prevA !== undefined)
      process.env.DOCUSEND_TELEMETRY_SIGNING_SECRET = prevA;
    if (prevB !== undefined) process.env.DOCUSEND_SIGNING_SECRET = prevB;
    if (prevC !== undefined) process.env.NEXTAUTH_SECRET = prevC;
  }

  const cb = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
  for (let i = 0; i < 5; i += 1) cb.recordFailure("team_a", 1000 + i * 100);
  assert.equal(cb.isOpen("team_a", 2000), true);
  assert.equal(cb.isOpen("team_b", 2000), false);

  const rl = new TenantTokenBucketRateLimiter(1, 0.1);
  assert.equal(rl.consume("team_a", 1, 1000).allowed, true);
  assert.equal(rl.consume("team_a", 1, 1000).allowed, false);
  assert.equal(rl.consume("team_b", 1, 1000).allowed, true);
});

test("R35-F11 API routes: Zod 400, 401, 403 spoofed/RBAC, 409 lock, SSE stream, CRUD & DELETE", async () => {
  process.env.DOCUSEND_TELEMETRY_SIGNING_SECRET =
    "test-telemetry-secret-123456";
  const service = new TelemetrySloService(new HarnessTelemetryRepo());

  const unauth = await handleGetTelemetrySlo(
    new Request(
      "http://localhost/api/v2/docusend_papermaker/telemetry-slo?teamId=team_alpha",
    ),
    {
      service,
      authDeps: {
        getSessionUserId: async () => null,
        findRestrictedToken: async () => null,
        findUserTeamMembership: async () => null,
      },
    },
  );
  assert.equal(unauth.status, 401);

  const spoofed = await handleGetTelemetrySlo(
    new Request(
      "http://localhost/api/v2/docusend_papermaker/telemetry-slo?teamId=team_alpha",
      {
        headers: { "x-tenant-id": "team_evil" },
      },
    ),
    { service, authDeps: makeAuthDeps("ADMIN") },
  );
  assert.equal(spoofed.status, 403);

  const badBody = await handlePostTelemetrySlo(
    new Request(
      "http://localhost/api/v2/docusend_papermaker/telemetry-slo?teamId=team_alpha",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ serviceName: "" }),
      },
    ),
    { service, authDeps: makeAuthDeps("MANAGER") },
  );
  assert.equal(badBody.status, 400);

  const sseRes = await handlePostTelemetrySlo(
    new Request(
      "http://localhost/api/v2/docusend_papermaker/telemetry-slo?teamId=team_alpha&stream=true",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify({
          serviceName: "signet-api",
          traces: [{ traceId: "tr_1", latencyMs: 700, isError: false }],
        }),
      },
    ),
    { service, authDeps: makeAuthDeps("MANAGER") },
  );
  assert.equal(sseRes.status, 201);
  assert.ok((await sseRes.text()).includes("event: completed"));

  const listRes = await handleGetTelemetrySlo(
    new Request(
      "http://localhost/api/v2/docusend_papermaker/telemetry-slo?teamId=team_alpha",
    ),
    { service, authDeps: makeAuthDeps("MEMBER") },
  );
  assert.equal(listRes.status, 200);
  const listJson = (await listRes.json()) as {
    data: TelemetrySloWindowRecord[];
  };
  assert.equal(listJson.data.length, 1);
  const id = listJson.data[0].id;

  const lockConflict = await handlePatchTelemetrySlo(
    new Request(
      "http://localhost/api/v2/docusend_papermaker/telemetry-slo?teamId=team_alpha",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, expectedVersion: 99, status: "ARCHIVED" }),
      },
    ),
    { service, authDeps: makeAuthDeps("MANAGER") },
  );
  assert.equal(lockConflict.status, 409);

  const delDenied = await handleDeleteTelemetrySlo(
    new Request(
      `http://localhost/api/v2/docusend_papermaker/telemetry-slo?teamId=team_alpha&id=${id}`,
      {
        method: "DELETE",
      },
    ),
    { service, authDeps: makeAuthDeps("MANAGER") },
  );
  assert.equal(delDenied.status, 403);

  const delOk = await handleDeleteTelemetrySlo(
    new Request(
      `http://localhost/api/v2/docusend_papermaker/telemetry-slo?teamId=team_alpha&id=${id}`,
      {
        method: "DELETE",
      },
    ),
    { service, authDeps: makeAuthDeps("ADMIN") },
  );
  assert.equal(delOk.status, 200);
});

test("OWN-14 preserves unit anomalies with head sampling off and uses nearest-rank p95", () => {
  const traces = Array.from({ length: 20 }, (_, i) => ({
    traceId: "span-" + i,
    latencyMs: i + 1,
    isError: i === 2,
    units: i === 7 ? 3 : 1,
  }));
  const sample = adaptiveHeadTailSample(traces, 0, 20);
  assert.deepEqual(
    sample.sampled.map((s) => s.traceId),
    ["span-2", "span-7", "span-19"],
  );
  assert.equal(sample.p95LatencyMs, 19);
  assert.equal(adaptiveHeadTailSample([], 1, 20).p95LatencyMs, 0);
  assert.equal(adaptiveHeadTailSample(traces, 1, 20).sampled.length, 20);
});

test("OWN-14 rejects untrusted trace attributes and fractional, negative or unsafe units", async () => {
  const { traceSampleSchema } = await import("../schema");
  const span = { traceId: "ordinary", latencyMs: 25, isError: false };
  for (const fields of [
    { units: -1 },
    { units: 0.25 },
    { units: Number.MAX_SAFE_INTEGER + 1 },
    { externalEmail: "private" },
  ]) {
    assert.equal(
      traceSampleSchema.safeParse({ ...span, ...fields }).success,
      false,
    );
  }
  const charged = traceSampleSchema.parse({ ...span, units: 2 });
  assert.deepEqual(adaptiveHeadTailSample([charged, span], 0, 500).sampled, [
    charged,
  ]);
});
