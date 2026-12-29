import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDeletePlatformIntegration,
  handleGetPlatformIntegration,
  handlePatchPlatformIntegration,
  handlePostPlatformIntegration,
} from "@/app/api/v2/docusend_papermaker/platform-integration/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  signPlatformBindingChecksum,
  verifyPlatformBindingChecksum,
} from "@/lib/platform-integration/crypto";
import {
  PrismaPlatformIntegrationRepository,
  type CreatePlatformBindingRepoInput,
  type PlatformIntegrationPrismaClient,
} from "@/lib/platform-integration/repository";
import { PlatformIntegrationService } from "@/lib/platform-integration/service";
import type { PlatformIntegrationBindingRecord } from "@/lib/platform-integration/types";

const TEST_SECRET = "test-platform-secret-0123456789abcdef0123456789abcdef";

function makeFakePrisma() {
  const rows: PlatformIntegrationBindingRecord[] = [];
  let seq = 1;
  const calls: string[] = [];

  const client: PlatformIntegrationPrismaClient = {
    platformIntegrationBinding: {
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
              (!where.platformId || r.platformId === where.platformId),
          )
          .slice(0, take);
      },
      async create({
        data,
      }: {
        data: CreatePlatformBindingRepoInput & { version: number };
      }) {
        calls.push("create");
        const now = new Date();
        const rec: PlatformIntegrationBindingRecord = {
          id: `bind_${seq++}`,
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
          bindingStatus: String(data.bindingStatus ?? rows[idx].bindingStatus),
          zedToken:
            data.zedToken !== undefined
              ? (data.zedToken as string | null)
              : rows[idx].zedToken,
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

describe("R35-F40 Final Platform Integration (P2 Signet Document Cloud)", () => {
  it("verifies HMAC-SHA256 checksums and triggers standalone fallback when peer is unreachable", async () => {
    const payload = {
      teamId: "team_a",
      platformId: "P2_SIGNET_DOCUMENT_CLOUD",
    };
    const sig = signPlatformBindingChecksum(payload, TEST_SECRET);
    assert.equal(
      verifyPlatformBindingChecksum(payload, sig, TEST_SECRET),
      true,
    );
    assert.equal(
      verifyPlatformBindingChecksum(
        { ...payload, platformId: "TAMPERED" },
        sig,
        TEST_SECRET,
      ),
      false,
    );

    const { client } = makeFakePrisma();
    const service = new PlatformIntegrationService(
      new PrismaPlatformIntegrationRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const fallback = await service.createBinding(
      {
        teamId: "team_a",
        idempotencyKey: "bind-offline",
        platformId: "P2_SIGNET_DOCUMENT_CLOUD",
        hopOverheadMs: 12,
        peerReachable: false,
        workflowRepos: ["R01", "R35"],
      },
      "user_1",
    );
    assert.equal(fallback.record.bindingStatus, "STANDALONE_FALLBACK");
    assert.equal(
      fallback.event.type,
      "com.signet.r35.final_platform_integration_p2_signet_document_cl.v1",
    );
  });

  it("enforces idempotency, 409 optimistic locking, and tenant isolation", async () => {
    const { client, calls } = makeFakePrisma();
    const service = new PlatformIntegrationService(
      new PrismaPlatformIntegrationRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const created = await service.createBinding(
      {
        teamId: "team_a",
        idempotencyKey: "bind-1",
        platformId: "P2_SIGNET_DOCUMENT_CLOUD",
        zedToken: "zed_abc123",
        hopOverheadMs: 14,
        peerReachable: true,
        workflowRepos: ["R01", "R43", "R34", "R33", "R35", "R24"],
      },
      "user_1",
    );
    assert.equal(created.idempotentReplay, false);
    assert.equal(created.record.bindingStatus, "CONNECTED");

    const replay = await service.createBinding(
      {
        teamId: "team_a",
        idempotencyKey: "bind-1",
        platformId: "P2_SIGNET_DOCUMENT_CLOUD",
        zedToken: "zed_abc123",
        hopOverheadMs: 14,
        peerReachable: true,
        workflowRepos: ["R01", "R43", "R34", "R33", "R35", "R24"],
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, created.record.id);

    const other = await service.listBindings({ teamId: "team_b", limit: 10 });
    assert.equal(other.items.length, 0);

    await assert.rejects(
      () =>
        service.updateBinding({
          teamId: "team_a",
          id: created.record.id,
          expectedVersion: 9,
          bindingStatus: "STANDALONE_FALLBACK",
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 409,
    );

    const updated = await service.updateBinding({
      teamId: "team_a",
      id: created.record.id,
      expectedVersion: 1,
      bindingStatus: "STANDALONE_FALLBACK",
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.bindingStatus, "STANDALONE_FALLBACK");

    const del = await service.deleteBinding("team_a", created.record.id);
    assert.equal(del.deleted, true);
    assert.ok(calls.includes("create"));
    assert.ok(calls.includes("updateMany"));
    assert.ok(calls.includes("deleteMany"));
  });

  it("opens per-tenant circuit breaker after 5 failures and enforces 429 rate limits", async () => {
    const repo = new PrismaPlatformIntegrationRepository(async () => {
      throw new Error("DB unavailable");
    });
    const rlService = new PlatformIntegrationService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 2,
    });
    await assert.rejects(() =>
      rlService.listBindings({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(() =>
      rlService.listBindings({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(
      () => rlService.listBindings({ teamId: "team_rl", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 429,
    );

    const cbService = new PlatformIntegrationService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 20,
    });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() =>
        cbService.listBindings({ teamId: "team_cb", limit: 5 }),
      );
    }
    assert.equal(cbService.isDegraded("team_cb"), true);
    await assert.rejects(
      () => cbService.listBindings({ teamId: "team_cb", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 503,
    );
  });

  it("handles REST routes (201/200/400/401/403/409) with Cache-Control: no-store", async () => {
    const { client } = makeFakePrisma();
    const service = new PlatformIntegrationService(
      new PrismaPlatformIntegrationRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const unauth = await handleGetPlatformIntegration(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/platform-integration?teamId=team_a",
      ),
      { service, authDeps: makeAuthDeps(null) },
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("cache-control"), "no-store");

    const bad = await handleGetPlatformIntegration(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/platform-integration",
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(bad.status, 400);

    const forbidden = await handlePostPlatformIntegration(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/platform-integration",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "bind-r1",
            platformId: "P2_SIGNET_DOCUMENT_CLOUD",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("MEMBER") },
    );
    assert.equal(forbidden.status, 403);

    const created = await handlePostPlatformIntegration(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/platform-integration",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "bind-r1",
            platformId: "P2_SIGNET_DOCUMENT_CLOUD",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(created.status, 201);
    const body = (await created.json()) as { item: { id: string } };

    const conflict = await handlePatchPlatformIntegration(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/platform-integration",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: body.item.id,
            expectedVersion: 5,
            bindingStatus: "STANDALONE_FALLBACK",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(conflict.status, 409);

    const del = await handleDeletePlatformIntegration(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/platform-integration?teamId=team_a&id=${body.item.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(del.status, 200);
  });
});
