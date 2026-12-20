import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDeleteDealPortalCnameSsl,
  handleGetDealPortalCnameSsl,
  handlePatchDealPortalCnameSsl,
  handlePostDealPortalCnameSsl,
} from "@/app/api/v2/docusend_papermaker/deal-portal-cname-ssl/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  signDealPortalSslChecksum,
  verifyDealPortalSslChecksum,
} from "@/lib/deal-portal-cname-ssl/crypto";
import {
  PrismaDealPortalCnameSslRepository,
  type CreateDealPortalSslRepoInput,
  type DealPortalCnameSslPrismaClient,
} from "@/lib/deal-portal-cname-ssl/repository";
import {
  DealPortalCnameSslService,
  evaluateCnameVerification,
} from "@/lib/deal-portal-cname-ssl/service";
import type { DealPortalCnameSslRecord } from "@/lib/deal-portal-cname-ssl/types";

const TEST_SECRET = "test-portal-ssl-secret-0123456789abcdef0123456789abcd";

function makeFakePrisma() {
  const rows: DealPortalCnameSslRecord[] = [];
  let seq = 1;
  const calls: string[] = [];

  const client: DealPortalCnameSslPrismaClient = {
    dealPortalCnameSsl: {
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
              (!where.hostname || r.hostname === where.hostname),
          )
          .slice(0, take);
      },
      async create({
        data,
      }: {
        data: CreateDealPortalSslRepoInput & { version: number };
      }) {
        calls.push("create");
        const now = new Date();
        const rec: DealPortalCnameSslRecord = {
          id: `portal_${seq++}`,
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
          verifyLatencySec:
            typeof data.verifyLatencySec === "number"
              ? data.verifyLatencySec
              : rows[idx].verifyLatencySec,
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

describe("R35-F65 Custom White-Label Deal Portal & CNAME Edge SSL", () => {
  it("evaluates CNAME verification and <90s SLA accurately", () => {
    const ok = evaluateCnameVerification({
      cnameTarget: "edge.docusend.internal",
      observedCname: "edge.docusend.internal.",
      verifyLatencySec: 28,
    });
    assert.equal(ok.verified, true);
    assert.equal(ok.slaMet, true);
    assert.equal(ok.status, "ACTIVE_SSL");

    const mismatch = evaluateCnameVerification({
      cnameTarget: "edge.docusend.internal",
      observedCname: "wrong.example.com",
      verifyLatencySec: 15,
    });
    assert.equal(mismatch.verified, false);
    assert.equal(mismatch.status, "DNS_ERROR");
  });

  it("verifies HMAC-SHA256 checksums, idempotency, 409 locking, and tenant isolation", async () => {
    const payload = { teamId: "team_a", hostname: "deals.bank.example" };
    const sig = signDealPortalSslChecksum(payload, TEST_SECRET);
    assert.equal(verifyDealPortalSslChecksum(payload, sig, TEST_SECRET), true);
    assert.equal(
      verifyDealPortalSslChecksum(
        { ...payload, hostname: "evil.example" },
        sig,
        TEST_SECRET,
      ),
      false,
    );

    const { client, calls } = makeFakePrisma();
    const service = new DealPortalCnameSslService(
      new PrismaDealPortalCnameSslRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const created = await service.createPortal(
      {
        teamId: "team_a",
        idempotencyKey: "ssl-1",
        hostname: "deals.bank.example",
        cnameTarget: "edge.docusend.internal",
        observedCname: "edge.docusend.internal",
        verifyLatencySec: 30,
        hstsEnabled: true,
      },
      "user_1",
    );
    assert.equal(created.idempotentReplay, false);
    assert.equal(created.record.status, "ACTIVE_SSL");
    assert.equal(created.record.tlsVersion, "TLSv1.3");
    assert.equal(
      created.event.type,
      "com.signet.r35.custom_white_label_deal_portal_cname_edge_ssl.v1",
    );

    const replay = await service.createPortal(
      {
        teamId: "team_a",
        idempotencyKey: "ssl-1",
        hostname: "deals.bank.example",
        cnameTarget: "edge.docusend.internal",
        verifyLatencySec: 30,
        hstsEnabled: true,
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, created.record.id);

    const other = await service.listPortals({ teamId: "team_b", limit: 10 });
    assert.equal(other.items.length, 0);

    await assert.rejects(
      () =>
        service.updatePortal({
          teamId: "team_a",
          id: created.record.id,
          expectedVersion: 9,
          status: "REVOKED",
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 409,
    );

    const updated = await service.updatePortal({
      teamId: "team_a",
      id: created.record.id,
      expectedVersion: 1,
      status: "REVOKED",
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "REVOKED");

    const del = await service.deletePortal("team_a", created.record.id);
    assert.equal(del.deleted, true);
    assert.ok(calls.includes("create"));
    assert.ok(calls.includes("updateMany"));
    assert.ok(calls.includes("deleteMany"));
  });

  it("opens per-tenant circuit breaker after 5 failures and enforces 429 rate limits", async () => {
    const repo = new PrismaDealPortalCnameSslRepository(async () => {
      throw new Error("DB unavailable");
    });
    const rlService = new DealPortalCnameSslService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 2,
    });
    await assert.rejects(() =>
      rlService.listPortals({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(() =>
      rlService.listPortals({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(
      () => rlService.listPortals({ teamId: "team_rl", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 429,
    );

    const cbService = new DealPortalCnameSslService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 20,
    });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() =>
        cbService.listPortals({ teamId: "team_cb", limit: 5 }),
      );
    }
    assert.equal(cbService.isDegraded("team_cb"), true);
    await assert.rejects(
      () => cbService.listPortals({ teamId: "team_cb", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 503,
    );
  });

  it("handles REST routes (201/200/400/401/403/409) with Cache-Control: no-store", async () => {
    const { client } = makeFakePrisma();
    const service = new DealPortalCnameSslService(
      new PrismaDealPortalCnameSslRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const unauth = await handleGetDealPortalCnameSsl(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/deal-portal-cname-ssl?teamId=team_a",
      ),
      { service, authDeps: makeAuthDeps(null) },
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("cache-control"), "no-store");

    const bad = await handlePostDealPortalCnameSsl(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/deal-portal-cname-ssl",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ teamId: "team_a", hostname: "not a host" }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(bad.status, 400);

    const forbidden = await handlePostDealPortalCnameSsl(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/deal-portal-cname-ssl",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "ssl-r1",
            hostname: "deals.bank.example",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("MEMBER") },
    );
    assert.equal(forbidden.status, 403);

    const created = await handlePostDealPortalCnameSsl(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/deal-portal-cname-ssl",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "ssl-r1",
            hostname: "deals.bank.example",
            observedCname: "edge.docusend.internal",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(created.status, 201);
    const body = (await created.json()) as { item: { id: string } };

    const conflict = await handlePatchDealPortalCnameSsl(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/deal-portal-cname-ssl",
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

    const del = await handleDeleteDealPortalCnameSsl(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/deal-portal-cname-ssl?teamId=team_a&id=${body.item.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(del.status, 200);
  });
});
