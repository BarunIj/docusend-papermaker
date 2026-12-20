import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDeleteApiSdk,
  handleGetApiSdk,
  handlePatchApiSdk,
  handlePostApiSdk,
} from "@/app/api/v2/docusend_papermaker/api-sdk/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  generateApiKeyGrant,
  signApiSdkChecksum,
  verifyApiKeyHash,
  verifyApiSdkChecksum,
} from "@/lib/api-sdk/crypto";
import {
  PrismaApiSdkRepository,
  type ApiSdkPrismaClient,
  type CreateApiKeyGrantRepoInput,
} from "@/lib/api-sdk/repository";
import { ApiSdkService } from "@/lib/api-sdk/service";
import type { ApiKeyGrantRecord } from "@/lib/api-sdk/types";

const TEST_SECRET = "test-api-sdk-secret-0123456789abcdef0123456789abcdef";

function makeFakePrisma() {
  const rows: ApiKeyGrantRecord[] = [];
  let seq = 1;
  const calls: string[] = [];

  const client: ApiSdkPrismaClient = {
    apiKeyGrant: {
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
              (!where.status || r.status === where.status),
          )
          .slice(0, take);
      },
      async create({
        data,
      }: {
        data: CreateApiKeyGrantRepoInput & { version: number };
      }) {
        calls.push("create");
        const now = new Date();
        const rec: ApiKeyGrantRecord = {
          id: `grant_${seq++}`,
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
          scopesJson: data.scopesJson ?? rows[idx].scopesJson,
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

describe("R35-F16 OpenAPI/gRPC & Typed Client SDKs", () => {
  it("hashes API keys with SHA-256 and signs/verifies HMAC checksums", () => {
    const { plainKey, keyPrefix, keyHash } = generateApiKeyGrant();
    assert.ok(plainKey.startsWith("ds_v1_"));
    assert.equal(keyPrefix, plainKey.slice(0, 14));
    assert.equal(verifyApiKeyHash(plainKey, keyHash), true);
    assert.equal(verifyApiKeyHash(`${plainKey}_tampered`, keyHash), false);

    const payload = { teamId: "t1", sdk: "typescript" };
    const sig = signApiSdkChecksum(payload, TEST_SECRET);
    assert.equal(verifyApiSdkChecksum(payload, sig, TEST_SECRET), true);
    assert.equal(
      verifyApiSdkChecksum({ ...payload, sdk: "rust" }, sig, TEST_SECRET),
      false,
    );
  });

  it("enforces idempotency, optimistic locking, tenant isolation, and delete via PrismaApiSdkRepository", async () => {
    const { client, calls } = makeFakePrisma();
    const repo = new PrismaApiSdkRepository(async () => client);
    const service = new ApiSdkService(repo, { secretOverride: TEST_SECRET });

    const created = await service.createGrant(
      {
        teamId: "team_a",
        idempotencyKey: "idem-001",
        sdkLanguage: "typescript",
        contractVersion: "v1.0.0",
        scopes: ["documents:read"],
      },
      "user_1",
    );
    assert.equal(created.idempotentReplay, false);
    assert.ok(created.plainKey);
    assert.equal(
      created.event.type,
      "com.signet.r35.frozen_v1_0_openapi_grpc_typed_client_sdks.v1",
    );

    const replay = await service.createGrant(
      {
        teamId: "team_a",
        idempotencyKey: "idem-001",
        sdkLanguage: "typescript",
        contractVersion: "v1.0.0",
        scopes: ["documents:read"],
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, created.record.id);

    // Cross-tenant isolation
    const otherTenantList = await service.listGrants({
      teamId: "team_b",
      limit: 10,
    });
    assert.equal(otherTenantList.items.length, 0);

    // Optimistic locking conflict
    await assert.rejects(
      () =>
        service.updateGrant({
          teamId: "team_a",
          id: created.record.id,
          expectedVersion: 99,
          status: "REVOKED",
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 409,
    );

    const updated = await service.updateGrant({
      teamId: "team_a",
      id: created.record.id,
      expectedVersion: 1,
      status: "REVOKED",
    });
    assert.equal(updated.record.status, "REVOKED");
    assert.equal(updated.record.version, 2);

    const deleted = await service.deleteGrant("team_a", created.record.id);
    assert.equal(deleted.deleted, true);
    assert.ok(calls.includes("create"));
    assert.ok(calls.includes("updateMany"));
    assert.ok(calls.includes("deleteMany"));
  });

  it("opens per-tenant circuit breaker after 5 failures and enforces 429 rate limits", async () => {
    const repo = new PrismaApiSdkRepository(async () => {
      throw new Error("DB unavailable");
    });
    const service = new ApiSdkService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 2,
    });

    await assert.rejects(() =>
      service.listGrants({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(() =>
      service.listGrants({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(
      () => service.listGrants({ teamId: "team_rl", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 429,
    );

    const cbService = new ApiSdkService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 20,
    });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() =>
        cbService.listGrants({ teamId: "team_cb", limit: 5 }),
      );
    }
    assert.equal(cbService.isDegraded("team_cb"), true);
    await assert.rejects(
      () => cbService.listGrants({ teamId: "team_cb", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 503,
    );
  });

  it("handles REST route status codes (201/200/400/401/403/409) with Cache-Control: no-store", async () => {
    const { client } = makeFakePrisma();
    const service = new ApiSdkService(
      new PrismaApiSdkRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    // 401 unauthenticated
    const unauth = await handleGetApiSdk(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/api-sdk?teamId=team_a",
      ),
      { service, authDeps: makeAuthDeps(null) },
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("cache-control"), "no-store");

    // 400 validation error
    const badReq = await handleGetApiSdk(
      new Request("http://localhost/api/v2/docusend_papermaker/api-sdk"),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(badReq.status, 400);

    // 403 forbidden role on POST
    const forbidden = await handlePostApiSdk(
      new Request("http://localhost/api/v2/docusend_papermaker/api-sdk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          idempotencyKey: "idem-route-1",
          scopes: ["documents:read"],
        }),
      }),
      { service, authDeps: makeAuthDeps("MEMBER") },
    );
    assert.equal(forbidden.status, 403);

    // 201 create
    const created = await handlePostApiSdk(
      new Request("http://localhost/api/v2/docusend_papermaker/api-sdk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          idempotencyKey: "idem-route-1",
          scopes: ["documents:read"],
        }),
      }),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(created.status, 201);
    assert.equal(created.headers.get("cache-control"), "no-store");
    const createdBody = (await created.json()) as { item: { id: string } };

    // 200 list
    const listed = await handleGetApiSdk(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/api-sdk?teamId=team_a",
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(listed.status, 200);

    // 409 conflict
    const conflict = await handlePatchApiSdk(
      new Request("http://localhost/api/v2/docusend_papermaker/api-sdk", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          id: createdBody.item.id,
          expectedVersion: 5,
          status: "REVOKED",
        }),
      }),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(conflict.status, 409);

    // 200 delete
    const del = await handleDeleteApiSdk(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/api-sdk?teamId=team_a&id=${createdBody.item.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(del.status, 200);
  });
});
