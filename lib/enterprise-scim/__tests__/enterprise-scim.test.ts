import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDeleteEnterpriseScim,
  handleGetEnterpriseScim,
  handlePatchEnterpriseScim,
  handlePostEnterpriseScim,
} from "@/app/api/v2/docusend_papermaker/enterprise-scim/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  computeChainedAuditHash,
  GENESIS_AUDIT_HASH,
  signScimChecksum,
  verifyScimChecksum,
} from "@/lib/enterprise-scim/crypto";
import {
  PrismaEnterpriseScimRepository,
  type CreateEnterpriseScimRepoInput,
  type EnterpriseScimPrismaClient,
} from "@/lib/enterprise-scim/repository";
import {
  EnterpriseScimService,
  mapScimGroupToRebacTuples,
} from "@/lib/enterprise-scim/service";
import type { EnterpriseScimSyncRecord } from "@/lib/enterprise-scim/types";

const TEST_SECRET = "test-scim-secret-0123456789abcdef0123456789abcdef";

function makeFakePrisma() {
  const rows: EnterpriseScimSyncRecord[] = [];
  let seq = 1;
  const calls: string[] = [];

  const client: EnterpriseScimPrismaClient = {
    enterpriseScimSync: {
      async findUnique({ where }) {
        calls.push("findUnique");
        const { teamId, idempotencyKey } = where.teamId_idempotencyKey;
        return (
          rows.find(
            (r) => r.teamId === teamId && r.idempotencyKey === idempotencyKey,
          ) ?? null
        );
      },
      async findFirst({ where, orderBy }) {
        calls.push("findFirst");
        const matched = rows.filter(
          (r) => r.teamId === where.teamId && (!where.id || r.id === where.id),
        );
        if (orderBy?.createdAt === "desc") {
          return matched[matched.length - 1] ?? null;
        }
        return matched[0] ?? null;
      },
      async findMany({ where, take }) {
        calls.push("findMany");
        return rows
          .filter(
            (r) =>
              r.teamId === where.teamId &&
              (!where.externalGroupId ||
                r.externalGroupId === where.externalGroupId),
          )
          .slice(0, take);
      },
      async create({
        data,
      }: {
        data: CreateEnterpriseScimRepoInput & { version: number };
      }) {
        calls.push("create");
        const now = new Date();
        const rec: EnterpriseScimSyncRecord = {
          id: `scim_${seq++}`,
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
          mappedRole: String(data.mappedRole ?? rows[idx].mappedRole),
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

describe("R35-F27 SSO (SAML/OIDC), SCIM & Immutable Audit Log", () => {
  it("maps SCIM groups to deduplicated ReBAC tuples and chains SHA-256 audit hashes", () => {
    const tuples = mapScimGroupToRebacTuples({
      teamId: "team_a",
      externalGroupId: "grp_1",
      mappedRole: "ADMIN",
      memberPrincipals: ["u1", "u2", "u1"],
    });
    assert.equal(tuples.length, 2);
    assert.equal(tuples[0].object, "team:team_a");
    assert.equal(tuples[0].relation, "admin");

    const h1 = computeChainedAuditHash(GENESIS_AUDIT_HASH, { seq: 1 });
    const h2 = computeChainedAuditHash(h1, { seq: 2 });
    assert.equal(h1.length, 64);
    assert.notEqual(h1, h2);

    const payload = { teamId: "team_a", group: "grp_1" };
    const sig = signScimChecksum(payload, TEST_SECRET);
    assert.equal(verifyScimChecksum(payload, sig, TEST_SECRET), true);
    assert.equal(
      verifyScimChecksum({ ...payload, group: "tampered" }, sig, TEST_SECRET),
      false,
    );
  });

  it("chains prevAuditHash across syncs and enforces idempotency, 409 lock, and tenant isolation", async () => {
    const { client, calls } = makeFakePrisma();
    const repo = new PrismaEnterpriseScimRepository(async () => client);
    const service = new EnterpriseScimService(repo, {
      secretOverride: TEST_SECRET,
    });

    const first = await service.createSync(
      {
        teamId: "team_a",
        idempotencyKey: "scim-1",
        idpProtocol: "OIDC",
        externalGroupId: "okta_admins",
        mappedRole: "ADMIN",
        memberPrincipals: ["alice@corp.io", "bob@corp.io"],
        propagationMs: 15,
      },
      "user_1",
    );
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.record.prevAuditHash, GENESIS_AUDIT_HASH);
    assert.equal(first.record.tupleCount, 2);
    assert.equal(
      first.event.type,
      "com.signet.r35.sso_saml_oidc_scim_immutable_audit_log.v1",
    );

    const second = await service.createSync(
      {
        teamId: "team_a",
        idempotencyKey: "scim-2",
        idpProtocol: "SAML_2_0",
        externalGroupId: "okta_members",
        mappedRole: "MEMBER",
        memberPrincipals: ["carol@corp.io"],
        propagationMs: 22,
      },
      "user_1",
    );
    assert.equal(second.record.prevAuditHash, first.record.auditChecksum);

    // Idempotent replay
    const replay = await service.createSync(
      {
        teamId: "team_a",
        idempotencyKey: "scim-1",
        idpProtocol: "OIDC",
        externalGroupId: "okta_admins",
        mappedRole: "ADMIN",
        memberPrincipals: ["alice@corp.io"],
        propagationMs: 15,
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, first.record.id);

    // Cross-tenant isolation
    const other = await service.listSyncs({ teamId: "team_b", limit: 10 });
    assert.equal(other.items.length, 0);

    // Optimistic locking conflict
    await assert.rejects(
      () =>
        service.updateSync({
          teamId: "team_a",
          id: first.record.id,
          expectedVersion: 9,
          status: "REVOKED",
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 409,
    );

    const updated = await service.updateSync({
      teamId: "team_a",
      id: first.record.id,
      expectedVersion: 1,
      status: "REVOKED",
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "REVOKED");

    const del = await service.deleteSync("team_a", first.record.id);
    assert.equal(del.deleted, true);
    assert.ok(calls.includes("create"));
    assert.ok(calls.includes("updateMany"));
    assert.ok(calls.includes("deleteMany"));
  });

  it("opens per-tenant circuit breaker after 5 failures and enforces 429 rate limits", async () => {
    const repo = new PrismaEnterpriseScimRepository(async () => {
      throw new Error("DB down");
    });
    const rlService = new EnterpriseScimService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 2,
    });
    await assert.rejects(() =>
      rlService.listSyncs({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(() =>
      rlService.listSyncs({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(
      () => rlService.listSyncs({ teamId: "team_rl", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 429,
    );

    const cbService = new EnterpriseScimService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 20,
    });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() =>
        cbService.listSyncs({ teamId: "team_cb", limit: 5 }),
      );
    }
    assert.equal(cbService.isDegraded("team_cb"), true);
    await assert.rejects(
      () => cbService.listSyncs({ teamId: "team_cb", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 503,
    );
  });

  it("handles REST routes (201/200/400/401/403/409) with Cache-Control: no-store", async () => {
    const { client } = makeFakePrisma();
    const service = new EnterpriseScimService(
      new PrismaEnterpriseScimRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const unauth = await handleGetEnterpriseScim(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/enterprise-scim?teamId=team_a",
      ),
      { service, authDeps: makeAuthDeps(null) },
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("cache-control"), "no-store");

    const bad = await handleGetEnterpriseScim(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/enterprise-scim",
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(bad.status, 400);

    const forbidden = await handlePostEnterpriseScim(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/enterprise-scim",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "scim-r1",
            externalGroupId: "grp_1",
            memberPrincipals: ["u1"],
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("MEMBER") },
    );
    assert.equal(forbidden.status, 403);

    const created = await handlePostEnterpriseScim(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/enterprise-scim",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "scim-r1",
            externalGroupId: "grp_1",
            memberPrincipals: ["u1"],
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(created.status, 201);
    const body = (await created.json()) as { item: { id: string } };

    const conflict = await handlePatchEnterpriseScim(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/enterprise-scim",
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

    const del = await handleDeleteEnterpriseScim(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/enterprise-scim?teamId=team_a&id=${body.item.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(del.status, 200);
  });
});
