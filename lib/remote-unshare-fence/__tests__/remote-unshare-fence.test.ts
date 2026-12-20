import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDeleteRemoteUnshareFence,
  handleGetRemoteUnshareFence,
  handlePatchRemoteUnshareFence,
  handlePostRemoteUnshareFence,
} from "@/app/api/v2/docusend_papermaker/remote-unshare-fence/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  signRemoteUnshareChecksum,
  verifyRemoteUnshareChecksum,
} from "@/lib/remote-unshare-fence/crypto";
import {
  PrismaRemoteUnshareFenceRepository,
  type CreateRemoteUnshareRepoInput,
  type RemoteUnshareFencePrismaClient,
} from "@/lib/remote-unshare-fence/repository";
import {
  evaluateFenceAccess,
  RemoteUnshareFenceService,
} from "@/lib/remote-unshare-fence/service";
import type { RemoteUnshareFenceRecord } from "@/lib/remote-unshare-fence/types";

const TEST_SECRET = "test-fence-secret-0123456789abcdef0123456789abcdef";

function makeFakePrisma() {
  const rows: RemoteUnshareFenceRecord[] = [];
  let seq = 1;
  const calls: string[] = [];

  const client: RemoteUnshareFencePrismaClient = {
    remoteUnshareFence: {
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
              (!where.linkId || r.linkId === where.linkId),
          )
          .slice(0, take);
      },
      async create({
        data,
      }: {
        data: CreateRemoteUnshareRepoInput & { version: number };
      }) {
        calls.push("create");
        const now = new Date();
        const rec: RemoteUnshareFenceRecord = {
          id: `fence_${seq++}`,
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

describe("R35-F55 Remote UNshare Kill-Switch & IP/ASN Fence", () => {
  it("blocks revoked links and blocked ASNs while allowing corporate VPN CIDR overrides", () => {
    assert.deepEqual(
      evaluateFenceAccess({
        status: "REVOKED",
        requestIp: "198.51.100.12",
        requestAsn: "AS15169",
        blockedAsns: [],
        allowlistCidrs: ["198.51.100.0/24"],
      }),
      { allowed: false, reason: "REVOKED" },
    );

    assert.deepEqual(
      evaluateFenceAccess({
        status: "ACTIVE",
        requestIp: "203.0.113.45",
        requestAsn: "AS9009",
        blockedAsns: ["AS9009"],
        allowlistCidrs: ["198.51.100.0/24"],
      }),
      { allowed: false, reason: "BLOCKED_ASN" },
    );

    assert.deepEqual(
      evaluateFenceAccess({
        status: "ACTIVE",
        requestIp: "198.51.100.42",
        requestAsn: "AS9009",
        blockedAsns: ["AS9009"],
        allowlistCidrs: ["198.51.100.0/24"],
      }),
      { allowed: true, reason: "ALLOWLIST_OVERRIDE" },
    );
  });

  it("verifies HMAC-SHA256 checksums, idempotency, 409 locking, and tenant isolation", async () => {
    const payload = { teamId: "team_a", linkId: "link_1" };
    const sig = signRemoteUnshareChecksum(payload, TEST_SECRET);
    assert.equal(verifyRemoteUnshareChecksum(payload, sig, TEST_SECRET), true);
    assert.equal(
      verifyRemoteUnshareChecksum(
        { ...payload, linkId: "TAMPERED" },
        sig,
        TEST_SECRET,
      ),
      false,
    );

    const { client, calls } = makeFakePrisma();
    const service = new RemoteUnshareFenceService(
      new PrismaRemoteUnshareFenceRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const created = await service.createFence(
      {
        teamId: "team_a",
        idempotencyKey: "fence-1",
        linkId: "link_1",
        blockedAsns: ["AS9009"],
        allowlistCidrs: ["198.51.100.0/24"],
        revokeImmediately: true,
        revokeLatencyMs: 14,
      },
      "user_1",
    );
    assert.equal(created.idempotentReplay, false);
    assert.equal(created.record.status, "REVOKED");
    assert.equal(created.event.data.meetsKillSla50Ms, true);
    assert.equal(
      created.event.type,
      "com.signet.r35.remote_unshare_kill_switch_ip_asn_fence.v1",
    );

    const replay = await service.createFence(
      {
        teamId: "team_a",
        idempotencyKey: "fence-1",
        linkId: "link_1",
        blockedAsns: ["AS9009"],
        allowlistCidrs: ["198.51.100.0/24"],
        revokeImmediately: true,
        revokeLatencyMs: 14,
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, created.record.id);

    const other = await service.listFences({ teamId: "team_b", limit: 10 });
    assert.equal(other.items.length, 0);

    await assert.rejects(
      () =>
        service.updateFence({
          teamId: "team_a",
          id: created.record.id,
          expectedVersion: 9,
          status: "ACTIVE",
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 409,
    );

    const updated = await service.updateFence({
      teamId: "team_a",
      id: created.record.id,
      expectedVersion: 1,
      status: "ACTIVE",
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "ACTIVE");

    const del = await service.deleteFence("team_a", created.record.id);
    assert.equal(del.deleted, true);
    assert.ok(calls.includes("create"));
    assert.ok(calls.includes("updateMany"));
    assert.ok(calls.includes("deleteMany"));
  });

  it("opens per-tenant circuit breaker after 5 failures and enforces 429 rate limits", async () => {
    const repo = new PrismaRemoteUnshareFenceRepository(async () => {
      throw new Error("DB unavailable");
    });
    const rlService = new RemoteUnshareFenceService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 2,
    });
    await assert.rejects(() =>
      rlService.listFences({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(() =>
      rlService.listFences({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(
      () => rlService.listFences({ teamId: "team_rl", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 429,
    );

    const cbService = new RemoteUnshareFenceService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 20,
    });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() =>
        cbService.listFences({ teamId: "team_cb", limit: 5 }),
      );
    }
    assert.equal(cbService.isDegraded("team_cb"), true);
    await assert.rejects(
      () => cbService.listFences({ teamId: "team_cb", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 503,
    );
  });

  it("handles REST routes (201/200/400/401/403/409) with Cache-Control: no-store", async () => {
    const { client } = makeFakePrisma();
    const service = new RemoteUnshareFenceService(
      new PrismaRemoteUnshareFenceRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const unauth = await handleGetRemoteUnshareFence(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/remote-unshare-fence?teamId=team_a",
      ),
      { service, authDeps: makeAuthDeps(null) },
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("cache-control"), "no-store");

    const bad = await handlePostRemoteUnshareFence(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/remote-unshare-fence",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ teamId: "team_a" }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(bad.status, 400);

    const forbidden = await handlePostRemoteUnshareFence(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/remote-unshare-fence",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "fence-r1",
            linkId: "link_1",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("MEMBER") },
    );
    assert.equal(forbidden.status, 403);

    const created = await handlePostRemoteUnshareFence(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/remote-unshare-fence",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "fence-r1",
            linkId: "link_1",
            blockedAsns: ["AS9009"],
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(created.status, 201);
    const body = (await created.json()) as { item: { id: string } };

    const conflict = await handlePatchRemoteUnshareFence(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/remote-unshare-fence",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: body.item.id,
            expectedVersion: 5,
            status: "REVOKED",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(conflict.status, 409);

    const del = await handleDeleteRemoteUnshareFence(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/remote-unshare-fence?teamId=team_a&id=${body.item.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(del.status, 200);
  });
});
