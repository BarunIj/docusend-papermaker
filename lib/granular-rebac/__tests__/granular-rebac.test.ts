import { createGranularRebacHandlers } from "@/app/api/v2/docusend_papermaker/granular-rebac/handlers";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  GRANULAR_REBAC_EVENT_TYPE,
  GranularRebacService,
  type PrismaGranularRebacClient,
  PrismaGranularRebacRepository,
  REBAC_PERMISSION_BITS,
  type RawGranularRebacRow,
  computePolicyAuditChecksum,
  executeWithExponentialJitterBackoff,
  verifyPolicyAuditChecksum,
} from "@/lib/granular-rebac";

const TEST_SIGNING_SECRET = "test-rebac-signing-secret-0123456789abcdef";
const BASE_URL =
  "http://localhost:3000/api/v2/docusend_papermaker/granular-rebac";

interface MockDelegateCallLog {
  findFirst: number;
  findUnique: number;
  findMany: number;
  create: number;
  updateMany: number;
  delete: number;
}

function createMockPrismaClient(options?: { failOnAll?: boolean }) {
  const rows = new Map<string, RawGranularRebacRow>();
  let seq = 1;
  const calls: MockDelegateCallLog = {
    findFirst: 0,
    findUnique: 0,
    findMany: 0,
    create: 0,
    updateMany: 0,
    delete: 0,
  };

  const maybeFail = () => {
    if (options?.failOnAll) {
      throw new Error("Simulated transient PostgreSQL error");
    }
  };

  const client: PrismaGranularRebacClient = {
    granularRebacPolicy: {
      async findFirst(args) {
        calls.findFirst++;
        maybeFail();
        const where = (args.where ?? {}) as Record<string, unknown>;
        for (const row of rows.values()) {
          if (
            (where.id === undefined || row.id === where.id) &&
            (where.teamId === undefined || row.teamId === where.teamId)
          ) {
            return { ...row };
          }
        }
        return null;
      },

      async findUnique(args) {
        calls.findUnique++;
        maybeFail();
        const where = (args.where ?? {}) as {
          teamId_idempotencyKey?: { teamId: string; idempotencyKey: string };
        };
        const composite = where.teamId_idempotencyKey;
        if (!composite) return null;
        for (const row of rows.values()) {
          if (
            row.teamId === composite.teamId &&
            row.idempotencyKey === composite.idempotencyKey
          ) {
            return { ...row };
          }
        }
        return null;
      },

      async findMany(args) {
        calls.findMany++;
        maybeFail();
        const where = (args.where ?? {}) as Record<string, unknown>;
        const orClauses = Array.isArray(where.OR)
          ? (where.OR as Record<string, unknown>[])
          : null;
        const matched: RawGranularRebacRow[] = [];

        for (const row of rows.values()) {
          if (where.teamId !== undefined && row.teamId !== where.teamId)
            continue;
          if (where.id !== undefined && row.id !== where.id) continue;
          if (
            where.resourceType !== undefined &&
            row.resourceType !== where.resourceType
          )
            continue;
          if (
            where.resourceId !== undefined &&
            row.resourceId !== where.resourceId
          )
            continue;
          if (
            where.principalId !== undefined &&
            row.principalId !== where.principalId
          )
            continue;
          if (where.status !== undefined && row.status !== where.status)
            continue;

          if (orClauses) {
            const matchesAny = orClauses.some(
              (clause) =>
                (clause.resourceType === undefined ||
                  row.resourceType === clause.resourceType) &&
                (clause.resourceId === undefined ||
                  row.resourceId === clause.resourceId),
            );
            if (!matchesAny) continue;
          }
          matched.push({ ...row });
        }

        const take = typeof args.take === "number" ? args.take : matched.length;
        return matched.slice(0, take);
      },

      async create(args) {
        calls.create++;
        maybeFail();
        const data = (args.data ?? {}) as Record<string, unknown>;
        for (const existing of rows.values()) {
          if (
            existing.teamId === data.teamId &&
            existing.idempotencyKey === data.idempotencyKey
          ) {
            const err = new Error("Unique constraint failed") as Error & {
              code?: string;
            };
            err.code = "P2002";
            throw err;
          }
        }
        const now = new Date();
        const row: RawGranularRebacRow = {
          id: `rebac_${seq++}`,
          teamId: String(data.teamId),
          idempotencyKey: String(data.idempotencyKey),
          resourceType: String(data.resourceType),
          resourceId: String(data.resourceId),
          principalId: String(data.principalId),
          relation: String(data.relation),
          permissionMask: Number(data.permissionMask),
          status: String(data.status ?? "ACTIVE"),
          version: Number(data.version ?? 1),
          auditChecksum: String(data.auditChecksum),
          payloadJson: data.payloadJson ?? {},
          createdByUserId: String(data.createdByUserId),
          createdAt: now,
          updatedAt: now,
        };
        rows.set(row.id, row);
        return { ...row };
      },

      async updateMany(args) {
        calls.updateMany++;
        maybeFail();
        const where = (args.where ?? {}) as Record<string, unknown>;
        const data = (args.data ?? {}) as Record<string, unknown>;
        let count = 0;
        for (const [id, row] of rows.entries()) {
          if (
            row.id === where.id &&
            row.teamId === where.teamId &&
            row.version === where.version
          ) {
            rows.set(id, {
              ...row,
              relation: String(data.relation ?? row.relation),
              permissionMask: Number(data.permissionMask ?? row.permissionMask),
              status: String(data.status ?? row.status),
              version: Number(data.version ?? row.version + 1),
              auditChecksum: String(data.auditChecksum ?? row.auditChecksum),
              payloadJson: data.payloadJson ?? row.payloadJson,
              updatedAt: new Date(),
            });
            count++;
          }
        }
        return { count };
      },

      async delete(args) {
        calls.delete++;
        maybeFail();
        const where = (args.where ?? {}) as { id: string };
        const existing = rows.get(where.id);
        if (!existing) {
          throw new Error("Record not found");
        }
        rows.delete(where.id);
        return { ...existing };
      },
    },
  };

  return { client, calls, rows };
}

function makeAuthDeps(options?: {
  userId?: string | null;
  role?: "ADMIN" | "MANAGER" | "MEMBER";
  status?: string;
}): Partial<AuthDependencies> {
  const userId =
    options?.userId === undefined ? "user_admin_1" : options.userId;
  const role = options?.role ?? "ADMIN";
  const status = options?.status ?? "ACTIVE";
  return {
    getSessionUserId: async () => userId,
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (uid, teamId) => {
      if (!uid || !teamId) return null;
      return { role, status, blockedAt: null };
    },
  };
}

describe("Feature R35-F07: Granular Folder/File ReBAC (R22)", () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv.DOCUSEND_REBAC_SIGNING_SECRET =
      process.env.DOCUSEND_REBAC_SIGNING_SECRET;
    savedEnv.DOCUSEND_SIGNING_SECRET = process.env.DOCUSEND_SIGNING_SECRET;
    savedEnv.NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET;
    process.env.DOCUSEND_REBAC_SIGNING_SECRET = TEST_SIGNING_SECRET;
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
  });

  it("calls PrismaGranularRebacRepository delegates across CRUD lifecycle", async () => {
    const { client, calls } = createMockPrismaClient();
    const repo = new PrismaGranularRebacRepository(client);
    const service = new GranularRebacService({ repository: repo });

    const created = await service.createPolicy(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem-repo-lifecycle-001",
        resourceType: "FOLDER",
        resourceId: "folder_root",
        principalId: "user_editor_1",
        relation: "EDITOR",
      },
      "user_admin_1",
    );

    assert.equal(created.idempotentReplay, false);
    assert.equal(calls.findUnique, 1);
    assert.equal(calls.create, 1);

    const listed = await service.listPolicies({ teamId: "team_alpha" });
    assert.equal(listed.policies.length, 1);
    assert.equal(calls.findMany, 1);

    const updated = await service.updatePolicy(
      {
        teamId: "team_alpha",
        id: created.policy.id,
        expectedVersion: 1,
        relation: "OWNER",
      },
      "user_admin_1",
    );
    assert.equal(updated.policy.version, 2);
    assert.equal(calls.findFirst >= 2, true);
    assert.equal(calls.updateMany, 1);

    const deleted = await service.deletePolicy(
      {
        teamId: "team_alpha",
        id: created.policy.id,
        expectedVersion: 2,
      },
      "user_admin_1",
    );
    assert.equal(deleted.deleted, true);
    assert.equal(calls.delete, 1);
  });

  it("supports positive API CRUD, Cache-Control no-store, idempotency replay, HMAC-SHA256, and CloudEvents 1.0", async () => {
    const { client } = createMockPrismaClient();
    const service = new GranularRebacService({
      repository: new PrismaGranularRebacRepository(client),
    });
    const handlers = createGranularRebacHandlers({
      service,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    });

    const createPayload = {
      teamId: "team_1",
      idempotencyKey: "idem-create-00001",
      resourceType: "FILE",
      resourceId: "file_contract_1",
      principalId: "user_guest_1",
      relation: "VIEWER",
      permissionMask:
        REBAC_PERMISSION_BITS.VIEW | REBAC_PERMISSION_BITS.DOWNLOAD,
      payloadJson: {
        parentFolderId: "folder_deals",
        inheritFromParent: true,
        notes: "Initial viewer grant",
      },
    };

    const postRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(createPayload),
      }),
    );
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");

    const postJson = await postRes.json();
    assert.equal(postJson.idempotentReplay, false);
    assert.equal(postJson.signatureVerified, true);
    assert.equal(postJson.cloudEvent.specversion, "1.0");
    assert.equal(postJson.cloudEvent.type, GRANULAR_REBAC_EVENT_TYPE);
    assert.equal(postJson.cloudEvent.datacontenttype, "application/json");
    assert.equal(postJson.policy.version, 1);

    // Verify HMAC-SHA256 checksum & tampering detection
    const checksumInput = {
      teamId: postJson.policy.teamId,
      idempotencyKey: postJson.policy.idempotencyKey,
      resourceType: postJson.policy.resourceType,
      resourceId: postJson.policy.resourceId,
      principalId: postJson.policy.principalId,
      relation: postJson.policy.relation,
      permissionMask: postJson.policy.permissionMask,
      status: postJson.policy.status,
      version: postJson.policy.version,
      payloadJson: postJson.policy.payloadJson,
      createdByUserId: postJson.policy.createdByUserId,
    };
    const expectedChecksum = computePolicyAuditChecksum(checksumInput);
    assert.equal(postJson.policy.auditChecksum, expectedChecksum);
    assert.equal(
      verifyPolicyAuditChecksum(checksumInput, postJson.policy.auditChecksum),
      true,
    );
    assert.equal(
      verifyPolicyAuditChecksum(
        { ...checksumInput, permissionMask: REBAC_PERMISSION_BITS.DELETE },
        postJson.policy.auditChecksum,
      ),
      false,
    );

    // Idempotency replay returns 200 with same policy ID
    const replayRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(createPayload),
      }),
    );
    assert.equal(replayRes.status, 200);
    const replayJson = await replayRes.json();
    assert.equal(replayJson.idempotentReplay, true);
    assert.equal(replayJson.policy.id, postJson.policy.id);
    assert.equal(replayJson.cloudEvent.data.action, "REPLAYED");

    // GET list
    const getRes = await handlers.GET(
      new Request(`${BASE_URL}?teamId=team_1`, { method: "GET" }),
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");
    const getJson = await getRes.json();
    assert.equal(getJson.policies.length, 1);

    // PATCH update
    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          id: postJson.policy.id,
          expectedVersion: 1,
          relation: "EDITOR",
          permissionMask:
            REBAC_PERMISSION_BITS.VIEW |
            REBAC_PERMISSION_BITS.EDIT |
            REBAC_PERMISSION_BITS.COMMENT,
        }),
      }),
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");
    const patchJson = await patchRes.json();
    assert.equal(patchJson.policy.version, 2);
    assert.equal(patchJson.policy.relation, "EDITOR");
    assert.equal(patchJson.cloudEvent.type, GRANULAR_REBAC_EVENT_TYPE);

    // DELETE
    const deleteRes = await handlers.DELETE(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          id: postJson.policy.id,
          expectedVersion: 2,
        }),
      }),
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
    const deleteJson = await deleteRes.json();
    assert.equal(deleteJson.deleted, true);
    assert.equal(deleteJson.cloudEvent.data.action, "DELETED");
  });

  it("evaluates R22 folder-to-file inheritance, deny overrides, and inheritFromParent=false", async () => {
    const { client } = createMockPrismaClient();
    const service = new GranularRebacService({
      repository: new PrismaGranularRebacRepository(client),
    });

    // Parent folder grants VIEW + DOWNLOAD + COMMENT + EDIT
    await service.createPolicy(
      {
        teamId: "team_inherit",
        idempotencyKey: "idem-folder-grant-01",
        resourceType: "FOLDER",
        resourceId: "folder_vdr_1",
        principalId: "user_analyst",
        relation: "EDITOR",
        permissionMask:
          REBAC_PERMISSION_BITS.VIEW |
          REBAC_PERMISSION_BITS.DOWNLOAD |
          REBAC_PERMISSION_BITS.COMMENT |
          REBAC_PERMISSION_BITS.EDIT,
      },
      "user_admin_1",
    );

    // Child file inherits folder grants but explicitly denies DOWNLOAD
    await service.createPolicy(
      {
        teamId: "team_inherit",
        idempotencyKey: "idem-file-deny-01",
        resourceType: "FILE",
        resourceId: "file_secret_1",
        principalId: "user_analyst",
        relation: "VIEWER",
        permissionMask: REBAC_PERMISSION_BITS.VIEW,
        payloadJson: {
          parentFolderId: "folder_vdr_1",
          inheritFromParent: true,
          denyMask: REBAC_PERMISSION_BITS.DOWNLOAD,
        },
      },
      "user_admin_1",
    );

    const evalWithInheritance = await service.evaluateAccess({
      teamId: "team_inherit",
      principalId: "user_analyst",
      resourceType: "FILE",
      resourceId: "file_secret_1",
      requiredMask: REBAC_PERMISSION_BITS.VIEW | REBAC_PERMISSION_BITS.EDIT,
    });

    assert.equal(evalWithInheritance.allowed, true);
    assert.equal(evalWithInheritance.inheritedFromPolicyIds.length, 1);
    assert.equal(
      (evalWithInheritance.effectiveMask & REBAC_PERMISSION_BITS.EDIT) !== 0,
      true,
    );
    assert.equal(
      (evalWithInheritance.effectiveMask & REBAC_PERMISSION_BITS.DOWNLOAD) ===
        0,
      true,
    );

    // Child file with inheritFromParent: false blocks folder EDIT inheritance
    await service.createPolicy(
      {
        teamId: "team_inherit",
        idempotencyKey: "idem-file-isolated-01",
        resourceType: "FILE",
        resourceId: "file_isolated_1",
        principalId: "user_analyst",
        relation: "RESTRICTED",
        permissionMask: REBAC_PERMISSION_BITS.VIEW,
        payloadJson: {
          parentFolderId: "folder_vdr_1",
          inheritFromParent: false,
        },
      },
      "user_admin_1",
    );

    const evalIsolated = await service.evaluateAccess({
      teamId: "team_inherit",
      principalId: "user_analyst",
      resourceType: "FILE",
      resourceId: "file_isolated_1",
      requiredMask: REBAC_PERMISSION_BITS.EDIT,
    });
    assert.equal(evalIsolated.allowed, false);
    assert.equal(evalIsolated.inheritedFromPolicyIds.length, 0);
  });

  it("streams SSE responses when Accept: text/event-stream or ?stream=true is requested", async () => {
    const { client } = createMockPrismaClient();
    const service = new GranularRebacService({
      repository: new PrismaGranularRebacRepository(client),
    });
    const handlers = createGranularRebacHandlers({
      service,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    });

    const sseByHeader = await handlers.GET(
      new Request(`${BASE_URL}?teamId=team_sse`, {
        method: "GET",
        headers: { accept: "text/event-stream" },
      }),
    );
    assert.equal(sseByHeader.status, 200);
    assert.match(
      sseByHeader.headers.get("content-type") ?? "",
      /text\/event-stream/i,
    );
    assert.equal(sseByHeader.headers.get("cache-control"), "no-store");
    const sseText = await sseByHeader.text();
    assert.match(sseText, /event: progress/);
    assert.match(sseText, /event: complete/);

    const sseByQuery = await handlers.POST(
      new Request(`${BASE_URL}?stream=true`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_sse",
          idempotencyKey: "idem-sse-post-001",
          resourceType: "FOLDER",
          resourceId: "folder_sse_1",
          principalId: "user_sse_1",
          relation: "VIEWER",
        }),
      }),
    );
    assert.equal(sseByQuery.status, 201);
    assert.match(
      sseByQuery.headers.get("content-type") ?? "",
      /text\/event-stream/i,
    );
    const postSseText = await sseByQuery.text();
    assert.match(
      postSseText,
      /com\.signet\.r35\.granular_folder_file_rebac_r22\.v1/,
    );
  });

  it("rejects invalid payloads with Zod 400", async () => {
    const { client } = createMockPrismaClient();
    const handlers = createGranularRebacHandlers({
      service: new GranularRebacService({
        repository: new PrismaGranularRebacRepository(client),
      }),
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    });

    const res = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          idempotencyKey: "short",
          resourceType: "INVALID_TYPE",
          resourceId: "res_1",
          principalId: "user_1",
          relation: "VIEWER",
          permissionMask: 9999,
        }),
      }),
    );
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const json = await res.json();
    assert.equal(json.error, "VALIDATION_ERROR");
  });

  it("returns 401 when unauthenticated, 403 on spoofed headers, and 403 on RBAC violation", async () => {
    const { client } = createMockPrismaClient();
    const service = new GranularRebacService({
      repository: new PrismaGranularRebacRepository(client),
    });

    // 401 Unauthenticated
    const unauthHandlers = createGranularRebacHandlers({
      service,
      authDeps: makeAuthDeps({ userId: null }),
    });
    const res401 = await unauthHandlers.GET(
      new Request(`${BASE_URL}?teamId=team_1`, { method: "GET" }),
    );
    assert.equal(res401.status, 401);

    // 403 Spoofed auth header
    const adminHandlers = createGranularRebacHandlers({
      service,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    });
    const res403Spoof = await adminHandlers.GET(
      new Request(`${BASE_URL}?teamId=team_1`, {
        method: "GET",
        headers: { "x-tenant-id": "team_spoofed" },
      }),
    );
    assert.equal(res403Spoof.status, 403);
    const spoofJson = await res403Spoof.json();
    assert.equal(spoofJson.error, "SPOOFED_AUTH_HEADER_REJECTED");

    // 403 RBAC: MEMBER cannot POST/PATCH/DELETE
    const memberHandlers = createGranularRebacHandlers({
      service,
      authDeps: makeAuthDeps({ role: "MEMBER" }),
    });
    const res403Rbac = await memberHandlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          idempotencyKey: "idem-member-denied-01",
          resourceType: "FILE",
          resourceId: "file_1",
          principalId: "user_2",
          relation: "VIEWER",
        }),
      }),
    );
    assert.equal(res403Rbac.status, 403);
    const rbacJson = await res403Rbac.json();
    assert.equal(rbacJson.error, "INSUFFICIENT_ROLE");
  });

  it("returns 404 on missing policy and 409 on optimistic lock version conflict", async () => {
    const { client } = createMockPrismaClient();
    const handlers = createGranularRebacHandlers({
      service: new GranularRebacService({
        repository: new PrismaGranularRebacRepository(client),
      }),
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    });

    const notFoundRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          id: "nonexistent_policy",
          expectedVersion: 1,
          status: "REVOKED",
        }),
      }),
    );
    assert.equal(notFoundRes.status, 404);

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          idempotencyKey: "idem-lock-00001",
          resourceType: "FILE",
          resourceId: "file_lock_1",
          principalId: "user_lock_1",
          relation: "VIEWER",
        }),
      }),
    );
    const created = await createRes.json();

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          id: created.policy.id,
          expectedVersion: 99,
          status: "REVOKED",
        }),
      }),
    );
    assert.equal(conflictRes.status, 409);
    const conflictJson = await conflictRes.json();
    assert.equal(conflictJson.error, "OPTIMISTIC_LOCK_CONFLICT");
  });

  it("enforces per-tenant 429 token-bucket rate limit and 503 circuit breaker open", async () => {
    // 429 rate limit test
    const { client: okClient } = createMockPrismaClient();
    const rateLimitedService = new GranularRebacService({
      repository: new PrismaGranularRebacRepository(okClient),
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.1),
      nowMs: () => 1_700_000_000_000,
    });
    const rlHandlers = createGranularRebacHandlers({
      service: rateLimitedService,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    });

    const first = await rlHandlers.GET(
      new Request(`${BASE_URL}?teamId=team_rl`, { method: "GET" }),
    );
    assert.equal(first.status, 200);

    const second = await rlHandlers.GET(
      new Request(`${BASE_URL}?teamId=team_rl`, { method: "GET" }),
    );
    assert.equal(second.status, 429);
    assert.ok(second.headers.get("retry-after"));

    // 503 circuit breaker test
    const { client: failingClient } = createMockPrismaClient({
      failOnAll: true,
    });
    const cbService = new GranularRebacService({
      repository: new PrismaGranularRebacRepository(failingClient),
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(2, 30_000, 15_000),
      backoff: { maxAttempts: 1 },
      nowMs: () => 1_700_000_000_000,
    });
    const cbHandlers = createGranularRebacHandlers({
      service: cbService,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    });

    const fail1 = await cbHandlers.GET(
      new Request(`${BASE_URL}?teamId=team_cb`, { method: "GET" }),
    );
    assert.equal(fail1.status, 500);
    const fail2 = await cbHandlers.GET(
      new Request(`${BASE_URL}?teamId=team_cb`, { method: "GET" }),
    );
    assert.equal(fail2.status, 500);

    // 3rd call hits open circuit breaker -> 503
    const openRes = await cbHandlers.GET(
      new Request(`${BASE_URL}?teamId=team_cb`, { method: "GET" }),
    );
    assert.equal(openRes.status, 503);
    const openJson = await openRes.json();
    assert.equal(openJson.error, "CIRCUIT_BREAKER_OPEN");
  });

  it("retries transient failures with exponential jitter backoff and fails closed when signing secret is missing", async () => {
    let attempts = 0;
    const delays: number[] = [];
    const recovered = await executeWithExponentialJitterBackoff(
      async () => {
        attempts++;
        if (attempts < 3) {
          throw new Error("Transient network blip");
        }
        return "ok";
      },
      {
        maxAttempts: 3,
        baseDelayMs: 10,
        maxDelayMs: 100,
        randomFn: () => 0.5,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
      },
    );
    assert.equal(recovered, "ok");
    assert.equal(attempts, 3);
    assert.equal(delays.length, 2);

    // Missing signing secret must throw EnvConfigError / HTTP 500 with zero hardcoded fallback
    delete process.env.DOCUSEND_REBAC_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    assert.throws(
      () =>
        computePolicyAuditChecksum({
          teamId: "team_1",
          idempotencyKey: "idem-no-secret-1",
          resourceType: "FILE",
          resourceId: "file_1",
          principalId: "user_1",
          relation: "VIEWER",
          permissionMask: 1,
          status: "ACTIVE",
          version: 1,
          payloadJson: {},
          createdByUserId: "user_admin_1",
        }),
      (err: unknown) => err instanceof EnvConfigError && err.httpStatus === 500,
    );

    const { client } = createMockPrismaClient();
    const handlers = createGranularRebacHandlers({
      service: new GranularRebacService({
        repository: new PrismaGranularRebacRepository(client),
      }),
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    });

    const missingSecretRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          idempotencyKey: "idem-no-secret-http-1",
          resourceType: "FILE",
          resourceId: "file_1",
          principalId: "user_1",
          relation: "VIEWER",
        }),
      }),
    );
    assert.equal(missingSecretRes.status, 500);
    const missingSecretJson = await missingSecretRes.json();
    assert.equal(missingSecretJson.error, "ENV_CONFIG_ERROR");
  });
});
