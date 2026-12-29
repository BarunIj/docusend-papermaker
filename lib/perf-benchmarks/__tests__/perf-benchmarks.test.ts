import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDeletePerfBenchmarks,
  handleGetPerfBenchmarks,
  handlePatchPerfBenchmarks,
  handlePostPerfBenchmarks,
} from "@/app/api/v2/docusend_papermaker/perf-benchmarks/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  signPerfChecksum,
  verifyPerfChecksum,
} from "@/lib/perf-benchmarks/crypto";
import {
  PrismaPerfBenchmarksRepository,
  type CreatePerfBenchmarkRepoInput,
  type PerfBenchmarksPrismaClient,
} from "@/lib/perf-benchmarks/repository";
import {
  computeLatencyReductionPct,
  PerfBenchmarksService,
} from "@/lib/perf-benchmarks/service";
import type { PerfBenchmarkRunRecord } from "@/lib/perf-benchmarks/types";

const TEST_SECRET = "test-perf-secret-0123456789abcdef0123456789abcdef";

function makeFakePrisma() {
  const rows: PerfBenchmarkRunRecord[] = [];
  let seq = 1;
  const calls: string[] = [];

  const client: PerfBenchmarksPrismaClient = {
    perfBenchmarkRun: {
      async findUnique({ where }) {
        calls.push("findUnique");
        const { teamId, idempotencyKey } = where.teamId_idempotencyKey;
        return (
          rows.find(
            (r) => r.teamId === teamId && r.idempotencyKey === idempotencyKey,
          ) ?? null
        );
      },
      async findFirst({ where }) {
        calls.push("findFirst");
        return (
          rows.find((r) => r.teamId === where.teamId && r.id === where.id) ??
          null
        );
      },
      async findMany({ where, take }) {
        calls.push("findMany");
        return rows
          .filter(
            (r) =>
              r.teamId === where.teamId &&
              (!where.routeKey || r.routeKey === where.routeKey),
          )
          .slice(0, take);
      },
      async create({
        data,
      }: {
        data: CreatePerfBenchmarkRepoInput & { version: number };
      }) {
        calls.push("create");
        const now = new Date();
        const rec: PerfBenchmarkRunRecord = {
          id: `perf_${seq++}`,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        rows.push(rec);
        return rec;
      },
      async updateMany({ where, data }) {
        calls.push("updateMany");
        const idx = rows.findIndex(
          (r) =>
            r.id === where.id &&
            r.teamId === where.teamId &&
            r.version === where.version,
        );
        if (idx === -1) return { count: 0 };
        rows[idx] = {
          ...rows[idx],
          status: String(data.status ?? rows[idx].status),
          optimizedP95Ms: Number(
            data.optimizedP95Ms ?? rows[idx].optimizedP95Ms,
          ),
          reductionPct: Number(data.reductionPct ?? rows[idx].reductionPct),
          cacheHitRatio: Number(data.cacheHitRatio ?? rows[idx].cacheHitRatio),
          auditChecksum: String(data.auditChecksum ?? rows[idx].auditChecksum),
          payloadJson: data.payloadJson ?? rows[idx].payloadJson,
          version: rows[idx].version + 1,
          updatedAt: new Date(),
        };
        return { count: 1 };
      },
      async deleteMany({ where }) {
        calls.push("deleteMany");
        const before = rows.length;
        const kept = rows.filter(
          (r) => !(r.id === where.id && r.teamId === where.teamId),
        );
        rows.length = 0;
        rows.push(...kept);
        return { count: before - rows.length };
      },
    },
  };

  return { client, rows, calls };
}

function makeAuthDeps(role: string | null = "ADMIN"): AuthDependencies {
  return {
    getSessionUserId: async () => (role ? "user_1" : null),
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () =>
      role ? { role, status: "ACTIVE", blockedAt: null } : null,
  };
}

describe("R35-F21 Edge Caching, Streaming & Latency Optimization", () => {
  it("computes latency reduction percentages and signs/verifies HMAC checksums", () => {
    assert.equal(computeLatencyReductionPct(500, 200), 60);
    assert.equal(computeLatencyReductionPct(400, 240), 40);

    const payload = { routeKey: "/api/v2/docs", reductionPct: 60 };
    const sig = signPerfChecksum(payload, TEST_SECRET);
    assert.equal(verifyPerfChecksum(payload, sig, TEST_SECRET), true);
    assert.equal(
      verifyPerfChecksum({ ...payload, reductionPct: 10 }, sig, TEST_SECRET),
      false,
    );
  });

  it("enforces idempotency, singleflight coalescing, optimistic locking, and tenant isolation", async () => {
    const { client, calls } = makeFakePrisma();
    const repo = new PrismaPerfBenchmarksRepository(async () => client);
    const service = new PerfBenchmarksService(repo, {
      secretOverride: TEST_SECRET,
    });

    const created = await service.createRun(
      {
        teamId: "team_a",
        idempotencyKey: "perf-idem-1",
        routeKey: "/api/v2/documents",
        cacheStrategy: "SINGLEFLIGHT_LRU",
        baselineP95Ms: 400,
        optimizedP95Ms: 180,
        cacheHitRatio: 0.92,
      },
      "user_1",
    );
    assert.equal(created.idempotentReplay, false);
    assert.equal(created.record.status, "VERIFIED");
    assert.equal(created.record.reductionPct, 55);
    assert.equal(
      created.event.type,
      "com.signet.r35.edge_caching_streaming_latency_optimization.v1",
    );

    const replay = await service.createRun(
      {
        teamId: "team_a",
        idempotencyKey: "perf-idem-1",
        routeKey: "/api/v2/documents",
        cacheStrategy: "SINGLEFLIGHT_LRU",
        baselineP95Ms: 400,
        optimizedP95Ms: 180,
        cacheHitRatio: 0.92,
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, created.record.id);

    // Cross-tenant isolation
    const other = await service.listRuns({ teamId: "team_b", limit: 10 });
    assert.equal(other.items.length, 0);

    // Optimistic locking conflict
    await assert.rejects(
      () =>
        service.updateRun({
          teamId: "team_a",
          id: created.record.id,
          expectedVersion: 99,
          status: "REGRESSED",
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 409,
    );

    const updated = await service.updateRun({
      teamId: "team_a",
      id: created.record.id,
      expectedVersion: 1,
      status: "REGRESSED",
      optimizedP95Ms: 360,
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.reductionPct, 10);

    const del = await service.deleteRun("team_a", created.record.id);
    assert.equal(del.deleted, true);
    assert.ok(calls.includes("create"));
    assert.ok(calls.includes("updateMany"));
    assert.ok(calls.includes("deleteMany"));
  });

  it("opens per-tenant circuit breaker after 5 failures and enforces 429 rate limits", async () => {
    const repo = new PrismaPerfBenchmarksRepository(async () => {
      throw new Error("DB down");
    });
    const rlService = new PerfBenchmarksService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 2,
    });

    await assert.rejects(() =>
      rlService.listRuns({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(() =>
      rlService.listRuns({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(
      () => rlService.listRuns({ teamId: "team_rl", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 429,
    );

    const cbService = new PerfBenchmarksService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 20,
    });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() =>
        cbService.listRuns({ teamId: "team_cb", limit: 5 }),
      );
    }
    assert.equal(cbService.isDegraded("team_cb"), true);
    await assert.rejects(
      () => cbService.listRuns({ teamId: "team_cb", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 503,
    );
  });

  it("handles REST routes (201/200/400/401/403/409) and SSE streaming with Cache-Control: no-store", async () => {
    const { client } = makeFakePrisma();
    const service = new PerfBenchmarksService(
      new PrismaPerfBenchmarksRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const unauth = await handleGetPerfBenchmarks(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/perf-benchmarks?teamId=team_a",
      ),
      { service, authDeps: makeAuthDeps(null) },
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("cache-control"), "no-store");

    const bad = await handleGetPerfBenchmarks(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/perf-benchmarks",
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(bad.status, 400);

    const forbidden = await handlePostPerfBenchmarks(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/perf-benchmarks",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "perf-route-1",
            routeKey: "/api/v2/docs",
            baselineP95Ms: 500,
            optimizedP95Ms: 200,
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("MEMBER") },
    );
    assert.equal(forbidden.status, 403);

    const created = await handlePostPerfBenchmarks(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/perf-benchmarks",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "perf-route-1",
            routeKey: "/api/v2/docs",
            baselineP95Ms: 500,
            optimizedP95Ms: 200,
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(created.status, 201);
    const body = (await created.json()) as { item: { id: string } };

    // SSE stream response
    const sse = await handleGetPerfBenchmarks(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/perf-benchmarks?teamId=team_a&stream=true",
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(sse.status, 200);
    assert.ok(sse.headers.get("content-type")?.includes("text/event-stream"));
    const sseText = await sse.text();
    assert.ok(sseText.includes("event: snapshot"));

    const conflict = await handlePatchPerfBenchmarks(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/perf-benchmarks",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: body.item.id,
            expectedVersion: 9,
            status: "VERIFIED",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(conflict.status, 409);

    const del = await handleDeletePerfBenchmarks(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/perf-benchmarks?teamId=team_a&id=${body.item.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(del.status, 200);
  });
});
