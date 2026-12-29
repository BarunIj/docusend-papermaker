import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/plugin-runtime/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  signAuditChecksum,
  verifyAuditChecksum,
} from "@/lib/plugin-runtime/crypto";
import type { PluginRuntimeRepository } from "@/lib/plugin-runtime/repository";
import { validateCapabilityManifest } from "@/lib/plugin-runtime/schema";
import { PluginRuntimeService } from "@/lib/plugin-runtime/service";
import {
  EVENT_TYPE,
  PluginRuntimeError,
  type CreateExtensionRecordData,
  type InstalledExtensionRecord,
  type ListExtensionsFilter,
  type UpdateExtensionRecordData,
} from "@/lib/plugin-runtime/types";

const TEST_SIGNING_SECRET = "test-plugin-runtime-signing-secret-2026";

class InMemoryPluginRuntimeRepository implements PluginRuntimeRepository {
  private readonly rows = new Map<string, InstalledExtensionRecord>();
  private seq = 1;
  public calls: string[] = [];
  public failNext: Error | null = null;

  private maybeThrow() {
    if (this.failNext) {
      const err = this.failNext;
      this.failNext = null;
      throw err;
    }
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<InstalledExtensionRecord | null> {
    this.calls.push("findByIdempotencyKey");
    this.maybeThrow();
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return row;
      }
    }
    return null;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<InstalledExtensionRecord | null> {
    this.calls.push("findById");
    this.maybeThrow();
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return row;
  }

  async listByTeam(
    filter: ListExtensionsFilter,
  ): Promise<InstalledExtensionRecord[]> {
    this.calls.push("listByTeam");
    this.maybeThrow();
    const results: InstalledExtensionRecord[] = [];
    for (const row of this.rows.values()) {
      if (row.teamId !== filter.teamId) continue;
      if (filter.pluginKey && row.pluginKey !== filter.pluginKey) continue;
      if (filter.status && row.status !== filter.status) continue;
      results.push(row);
    }
    return results.slice(0, filter.limit ?? 50);
  }

  async create(
    data: CreateExtensionRecordData,
  ): Promise<InstalledExtensionRecord> {
    this.calls.push("create");
    this.maybeThrow();
    const now = new Date();
    const record: InstalledExtensionRecord = {
      id: `ext_${this.seq++}`,
      ...data,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    return record;
  }

  async updateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateExtensionRecordData,
  ): Promise<InstalledExtensionRecord | null> {
    this.calls.push("updateWithOptimisticLock");
    this.maybeThrow();
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return null;
    if (existing.version !== expectedVersion) return null;

    const updated: InstalledExtensionRecord = {
      ...existing,
      hookPoint: data.hookPoint ?? existing.hookPoint,
      capabilitiesJson: data.capabilitiesJson ?? existing.capabilitiesJson,
      coldStartMs: data.coldStartMs ?? existing.coldStartMs,
      status: data.status ?? existing.status,
      payloadJson: data.payloadJson ?? existing.payloadJson,
      auditChecksum: data.auditChecksum,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.rows.set(id, updated);
    return updated;
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    this.calls.push("delete");
    this.maybeThrow();
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    return this.rows.delete(id);
  }
}

function makeAuthDeps(overrides?: Partial<AuthDependencies>): AuthDependencies {
  return {
    getSessionUserId: async () => "user_admin_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F32 capability sandbox & crypto", () => {
  it("allows valid capability manifests and rejects disallowed capabilities", () => {
    const allowed = validateCapabilityManifest([
      "document.read",
      "webhook.emit",
      "watermark.render",
      "analytics.read",
    ]);
    assert.equal(allowed.valid, true);
    assert.equal(allowed.denied.length, 0);

    for (const badCap of ["fs.write", "net.raw", "env.read", "exec.shell"]) {
      const result = validateCapabilityManifest(["document.read", badCap]);
      assert.equal(result.valid, false);
      assert.deepEqual(result.denied, [badCap]);
    }
  });

  it("signs and verifies HMAC-SHA256 audit checksums deterministically", () => {
    const a = { z: 1, a: "hello", nested: { b: true, a: [1, 2] } };
    const b = { nested: { a: [1, 2], b: true }, a: "hello", z: 1 };
    const sigA = signAuditChecksum(a, TEST_SIGNING_SECRET);
    const sigB = signAuditChecksum(b, TEST_SIGNING_SECRET);

    assert.equal(sigA, sigB);
    assert.equal(sigA.length, 64);
    assert.equal(verifyAuditChecksum(b, sigA, TEST_SIGNING_SECRET), true);
    assert.equal(
      verifyAuditChecksum({ ...b, z: 2 }, sigA, TEST_SIGNING_SECRET),
      false,
    );
  });

  it("fails closed when signing secret env vars are missing", () => {
    const saved = {
      PLUGIN_RUNTIME_SIGNING_SECRET: process.env.PLUGIN_RUNTIME_SIGNING_SECRET,
      DOCUSEND_SIGNING_SECRET: process.env.DOCUSEND_SIGNING_SECRET,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    };
    delete process.env.PLUGIN_RUNTIME_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(
        () => signAuditChecksum({ pluginKey: "acme" }),
        EnvConfigError,
      );
    } finally {
      if (saved.PLUGIN_RUNTIME_SIGNING_SECRET !== undefined) {
        process.env.PLUGIN_RUNTIME_SIGNING_SECRET =
          saved.PLUGIN_RUNTIME_SIGNING_SECRET;
      }
      if (saved.DOCUSEND_SIGNING_SECRET !== undefined) {
        process.env.DOCUSEND_SIGNING_SECRET = saved.DOCUSEND_SIGNING_SECRET;
      }
      if (saved.NEXTAUTH_SECRET !== undefined) {
        process.env.NEXTAUTH_SECRET = saved.NEXTAUTH_SECRET;
      }
    }
  });
});

describe("R35-F32 PluginRuntimeService", () => {
  it("rejects disallowed sandbox capabilities during install", async () => {
    const repo = new InMemoryPluginRuntimeRepository();
    const service = new PluginRuntimeService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });

    await assert.rejects(
      () =>
        service.installExtension("user_1", {
          teamId: "team_a",
          idempotencyKey: "idem_bad_1",
          pluginKey: "evil.plugin",
          hookPoint: "document.after_sign",
          capabilities: ["document.read", "fs.write"],
        }),
      (err: unknown) =>
        err instanceof PluginRuntimeError &&
        err.httpStatus === 400 &&
        err.code === "CAPABILITY_SANDBOX_VIOLATION",
    );
    assert.deepEqual(repo.calls, []);
  });

  it("enforces <20ms cold-start SLA, idempotency replay, optimistic locking 409, and tenant isolation", async () => {
    const repo = new InMemoryPluginRuntimeRepository();
    const service = new PluginRuntimeService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });

    const installed = await service.installExtension("user_1", {
      teamId: "team_a",
      idempotencyKey: "idem_1",
      pluginKey: "acme.watermark",
      hookPoint: "document.after_sign",
      capabilities: ["document.read", "watermark.render"],
      coldStartMs: 25,
    });

    assert.equal(installed.idempotentReplay, false);
    assert.equal(installed.coldStartSlaBreached, true);
    assert.equal(installed.record.status, "DEGRADED");
    assert.equal(installed.event.specversion, "1.0");
    assert.equal(installed.event.type, EVENT_TYPE);

    const replay = await service.installExtension("user_1", {
      teamId: "team_a",
      idempotencyKey: "idem_1",
      pluginKey: "acme.watermark",
      hookPoint: "document.after_sign",
      capabilities: ["document.read", "watermark.render"],
      coldStartMs: 10,
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, installed.record.id);

    await assert.rejects(
      () => service.getExtension("team_b", installed.record.id),
      (err: unknown) =>
        err instanceof PluginRuntimeError && err.httpStatus === 404,
    );

    const updated = await service.updateExtension("user_1", {
      teamId: "team_a",
      id: installed.record.id,
      expectedVersion: 1,
      coldStartMs: 10,
      status: "ENABLED",
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "ENABLED");
    assert.equal(updated.coldStartSlaBreached, false);

    await assert.rejects(
      () =>
        service.updateExtension("user_1", {
          teamId: "team_a",
          id: installed.record.id,
          expectedVersion: 1,
          status: "DISABLED",
        }),
      (err: unknown) =>
        err instanceof PluginRuntimeError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );

    assert.ok(repo.calls.includes("findByIdempotencyKey"));
    assert.ok(repo.calls.includes("create"));
    assert.ok(repo.calls.includes("updateWithOptimisticLock"));
  });

  it("opens sliding-window circuit breaker after 5 failures and enforces 429 rate limit", async () => {
    const repo = new InMemoryPluginRuntimeRepository();
    const cb = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const service = new PluginRuntimeService({
      repository: repo,
      circuitBreaker: cb,
      signingSecret: TEST_SIGNING_SECRET,
    });

    for (let i = 0; i < 5; i += 1) {
      repo.failNext = new Error("DB transient failure");
      await assert.rejects(() => service.listExtensions({ teamId: "team_cb" }));
    }

    await assert.rejects(
      () => service.listExtensions({ teamId: "team_cb" }),
      (err: unknown) =>
        err instanceof PluginRuntimeError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN",
    );

    const tightLimiter = new TenantTokenBucketRateLimiter(1, 0.1);
    const rlService = new PluginRuntimeService({
      repository: repo,
      rateLimiter: tightLimiter,
      signingSecret: TEST_SIGNING_SECRET,
    });
    await rlService.listExtensions({ teamId: "team_rl" });
    await assert.rejects(
      () => rlService.listExtensions({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof PluginRuntimeError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMIT_EXCEEDED",
    );
  });
});

describe("R35-F32 HTTP route handlers", () => {
  it("handles 201/200/400/401/403/409 with Cache-Control: no-store", async () => {
    const repo = new InMemoryPluginRuntimeRepository();
    const service = new PluginRuntimeService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });
    const authDeps = makeAuthDeps();

    // 401 unauthenticated
    const unauthRes = await handleGet(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/plugin-runtime?teamId=team_a",
      ),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofRes = await handleGet(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/plugin-runtime?teamId=team_a",
        { headers: { "x-tenant-id": "team_other" } },
      ),
      { service, authDeps },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 403 insufficient role for POST
    const forbiddenRoleRes = await handlePost(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/plugin-runtime",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "k_member",
            pluginKey: "acme.analytics",
            hookPoint: "document.viewed",
            capabilities: ["analytics.read"],
          }),
        },
      ),
      {
        service,
        authDeps: makeAuthDeps({
          findUserTeamMembership: async () => ({
            role: "MEMBER",
            status: "ACTIVE",
            blockedAt: null,
          }),
        }),
      },
    );
    assert.equal(forbiddenRoleRes.status, 403);
    assert.equal(forbiddenRoleRes.headers.get("cache-control"), "no-store");

    // 400 sandbox violation
    const badCapRes = await handlePost(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/plugin-runtime",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "k_bad",
            pluginKey: "acme.bad",
            hookPoint: "document.after_sign",
            capabilities: ["env.read"],
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(badCapRes.status, 400);
    assert.equal(badCapRes.headers.get("cache-control"), "no-store");

    // 201 create
    const createRes = await handlePost(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/plugin-runtime",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "k_ok_1",
            pluginKey: "acme.webhook",
            hookPoint: "document.after_sign",
            capabilities: ["webhook.emit"],
            coldStartMs: 11,
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdJson = (await createRes.json()) as {
      data: InstalledExtensionRecord;
    };
    assert.equal(createdJson.data.status, "ENABLED");

    // 200 list
    const listRes = await handleGet(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/plugin-runtime?teamId=team_a",
      ),
      { service, authDeps },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    // 409 optimistic lock conflict
    const conflictRes = await handlePatch(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/plugin-runtime",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: createdJson.data.id,
            expectedVersion: 99,
            status: "DISABLED",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 delete
    const deleteRes = await handleDelete(
      new Request(
        `https://example.test/api/v2/docusend_papermaker/plugin-runtime?teamId=team_a&id=${createdJson.data.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
