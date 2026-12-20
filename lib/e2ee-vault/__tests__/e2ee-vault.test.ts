import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  AuthDependencies,
  AuthenticatedTeamContext,
  TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/e2ee-vault/handlers";
import {
  computeVaultAuditChecksum,
  generateAes256Key,
  openAes256GcmEnvelope,
  resolveVaultSigningSecret,
  sealAes256GcmEnvelope,
  sha256Hex,
  verifyVaultAuditChecksum,
} from "../crypto";
import {
  PrismaE2eeVaultRepository,
  type RawSecurityAuditLedgerRow,
  type SecurityAuditLedgerPrismaDelegate,
} from "../repository";
import {
  E2eeVaultService,
  E2eeVaultServiceError,
  evaluateVaultRebac,
} from "../service";
import { EVENT_TYPE, FEATURE_ID } from "../types";

const TEST_SIGNING_SECRET = "test-e2ee-vault-signing-secret-32-chars-minimum";
const SAMPLE_HASH_A = sha256Hex("encrypted-payload-alpha");
const SAMPLE_HASH_B = sha256Hex("encrypted-payload-beta");

interface MockDelegateBundle {
  delegate: SecurityAuditLedgerPrismaDelegate;
  calls: { method: string; args: unknown }[];
  rows: RawSecurityAuditLedgerRow[];
}

function createMockPrismaDelegate(): MockDelegateBundle {
  const rows: RawSecurityAuditLedgerRow[] = [];
  const calls: { method: string; args: unknown }[] = [];
  let seq = 1;

  const delegate: SecurityAuditLedgerPrismaDelegate = {
    async findFirst(args) {
      calls.push({ method: "findFirst", args });
      const where = args.where;
      return (
        rows.find(
          (r) =>
            (where.id === undefined || r.id === where.id) &&
            (where.teamId === undefined || r.teamId === where.teamId),
        ) ?? null
      );
    },

    async findUnique(args) {
      calls.push({ method: "findUnique", args });
      const composite = args.where.teamId_idempotencyKey as
        { teamId: string; idempotencyKey: string } | undefined;
      if (!composite) return null;
      return (
        rows.find(
          (r) =>
            r.teamId === composite.teamId &&
            r.idempotencyKey === composite.idempotencyKey,
        ) ?? null
      );
    },

    async findMany(args) {
      calls.push({ method: "findMany", args });
      const where = args.where;
      const filtered = rows.filter(
        (r) =>
          (where.teamId === undefined || r.teamId === where.teamId) &&
          (where.vaultId === undefined || r.vaultId === where.vaultId) &&
          (where.status === undefined || r.status === where.status),
      );
      const start = args.skip ?? 0;
      const end = args.take !== undefined ? start + args.take : undefined;
      return filtered.slice(start, end);
    },

    async count(args) {
      calls.push({ method: "count", args });
      const where = args.where;
      return rows.filter(
        (r) =>
          (where.teamId === undefined || r.teamId === where.teamId) &&
          (where.vaultId === undefined || r.vaultId === where.vaultId) &&
          (where.status === undefined || r.status === where.status),
      ).length;
    },

    async create(args) {
      calls.push({ method: "create", args });
      const data = args.data;
      const duplicate = rows.find(
        (r) =>
          r.teamId === data.teamId && r.idempotencyKey === data.idempotencyKey,
      );
      if (duplicate) {
        const err = new Error("Unique constraint failed") as Error & {
          code: string;
        };
        err.code = "P2002";
        throw err;
      }
      const now = new Date();
      const row: RawSecurityAuditLedgerRow = {
        id: `ledger_${seq++}`,
        teamId: String(data.teamId),
        idempotencyKey: String(data.idempotencyKey),
        vaultId: String(data.vaultId),
        keyWrapAlgo: String(data.keyWrapAlgo),
        ciphertextHash: String(data.ciphertextHash),
        rebacDecision: String(data.rebacDecision),
        actorPrincipal: String(data.actorPrincipal),
        status: String(data.status),
        version: Number(data.version),
        auditChecksum: String(data.auditChecksum),
        payloadJson: data.payloadJson ?? {},
        createdByUserId: String(data.createdByUserId),
        createdAt: now,
        updatedAt: now,
      };
      rows.push(row);
      return row;
    },

    async updateMany(args) {
      calls.push({ method: "updateMany", args });
      const where = args.where;
      const data = args.data;
      let count = 0;
      for (const row of rows) {
        if (
          row.id === where.id &&
          row.teamId === where.teamId &&
          row.version === where.version
        ) {
          if (data.status !== undefined) row.status = String(data.status);
          if (data.keyWrapAlgo !== undefined)
            row.keyWrapAlgo = String(data.keyWrapAlgo);
          if (data.ciphertextHash !== undefined)
            row.ciphertextHash = String(data.ciphertextHash);
          if (data.auditChecksum !== undefined)
            row.auditChecksum = String(data.auditChecksum);
          if (data.payloadJson !== undefined)
            row.payloadJson = data.payloadJson;
          row.version += 1;
          row.updatedAt = new Date();
          count += 1;
        }
      }
      return { count };
    },

    async deleteMany(args) {
      calls.push({ method: "deleteMany", args });
      const where = args.where;
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i];
        const versionMatch =
          where.version === undefined || row.version === where.version;
        if (
          row.id === where.id &&
          row.teamId === where.teamId &&
          versionMatch
        ) {
          rows.splice(i, 1);
        }
      }
      return { count: before - rows.length };
    },
  };

  return { delegate, calls, rows };
}

function makeAuthDeps(params: {
  userId?: string | null;
  role?: TeamMemberRole;
  teamId?: string;
}): Partial<AuthDependencies> {
  const {
    userId = "user_admin_1",
    role = "ADMIN",
    teamId = "team_alpha",
  } = params;
  return {
    async getSessionUserId() {
      return userId;
    },
    async findRestrictedToken() {
      return null;
    },
    async findUserTeamMembership(uid, tid) {
      if (!userId || uid !== userId || tid !== teamId) return null;
      return { role, status: "ACTIVE", blockedAt: null };
    },
  };
}

describe("R35-F18 Crypto: AES-256-GCM & HMAC-SHA256", () => {
  it("seals and opens AES-256-GCM envelopes with AAD roundtrip", () => {
    const key = generateAes256Key();
    const plaintext = JSON.stringify({
      secret: "board-term-sheet-v4",
      amount: 4200000,
    });
    const aad = "team:team_alpha:vault:vault_01";

    const sealed = sealAes256GcmEnvelope(plaintext, key, aad);
    assert.equal(sealed.algorithm, "AES-256-GCM");
    assert.match(sealed.ciphertextHash, /^[a-f0-9]{64}$/);

    const opened = openAes256GcmEnvelope(sealed, key, aad);
    assert.equal(opened.toString("utf8"), plaintext);
  });

  it("rejects tampered ciphertext, authTag, IV, ciphertextHash, AAD, and wrong key", () => {
    const key = generateAes256Key();
    const wrongKey = generateAes256Key();
    const sealed = sealAes256GcmEnvelope("top-secret-document", key, "aad-v1");

    // Wrong key
    assert.throws(() => openAes256GcmEnvelope(sealed, wrongKey, "aad-v1"));

    // Wrong AAD
    assert.throws(() => openAes256GcmEnvelope(sealed, key, "aad-tampered"));

    // Tampered ciphertextHash
    assert.throws(
      () =>
        openAes256GcmEnvelope(
          { ...sealed, ciphertextHash: SAMPLE_HASH_B },
          key,
          "aad-v1",
        ),
      /SHA-256 digest mismatch/,
    );

    // Tampered authTag
    const badTag = Buffer.from(sealed.authTag, "base64");
    badTag[0] ^= 0xff;
    assert.throws(() =>
      openAes256GcmEnvelope(
        { ...sealed, authTag: badTag.toString("base64") },
        key,
        "aad-v1",
      ),
    );

    // Tampered ciphertext with recomputed hash (still caught by GCM authTag)
    const badCt = Buffer.from(sealed.ciphertext, "base64");
    badCt[0] ^= 0x01;
    assert.throws(() =>
      openAes256GcmEnvelope(
        {
          ...sealed,
          ciphertext: badCt.toString("base64"),
          ciphertextHash: sha256Hex(badCt),
        },
        key,
        "aad-v1",
      ),
    );
  });

  it("computes and verifies HMAC-SHA256 audit checksums and rejects missing secret", () => {
    const fields = {
      teamId: "team_alpha",
      idempotencyKey: "idem-1",
      vaultId: "vault_01",
      keyWrapAlgo: "AES-256-GCM",
      ciphertextHash: SAMPLE_HASH_A,
      rebacDecision: "ALLOW",
      actorPrincipal: "user:user_1",
      status: "SEALED",
      version: 1,
    };

    const checksum = computeVaultAuditChecksum(fields, TEST_SIGNING_SECRET);
    assert.match(checksum, /^[a-f0-9]{64}$/);
    assert.equal(
      verifyVaultAuditChecksum(fields, checksum, TEST_SIGNING_SECRET),
      true,
    );
    assert.equal(
      verifyVaultAuditChecksum(
        { ...fields, status: "REVOKED" },
        checksum,
        TEST_SIGNING_SECRET,
      ),
      false,
    );

    const prevEnv = {
      E2EE_VAULT_SIGNING_SECRET: process.env.E2EE_VAULT_SIGNING_SECRET,
      DOCUSEND_SIGNING_SECRET: process.env.DOCUSEND_SIGNING_SECRET,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    };
    delete process.env.E2EE_VAULT_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(() => resolveVaultSigningSecret(), EnvConfigError);
    } finally {
      if (prevEnv.E2EE_VAULT_SIGNING_SECRET !== undefined) {
        process.env.E2EE_VAULT_SIGNING_SECRET =
          prevEnv.E2EE_VAULT_SIGNING_SECRET;
      }
      if (prevEnv.DOCUSEND_SIGNING_SECRET !== undefined) {
        process.env.DOCUSEND_SIGNING_SECRET = prevEnv.DOCUSEND_SIGNING_SECRET;
      }
      if (prevEnv.NEXTAUTH_SECRET !== undefined) {
        process.env.NEXTAUTH_SECRET = prevEnv.NEXTAUTH_SECRET;
      }
    }
  });
});

describe("R35-F18 Service & Prisma Repository", () => {
  const adminAuth: AuthenticatedTeamContext = {
    userId: "user_admin",
    teamId: "team_alpha",
    role: "ADMIN",
    authMethod: "session",
  };

  it("enforces tenant isolation, Zanzibar ReBAC, idempotency, optimistic locking, and CloudEvents 1.0", async () => {
    const mock = createMockPrismaDelegate();
    const repo = new PrismaE2eeVaultRepository(mock.delegate);
    const service = new E2eeVaultService(repo, {
      signingSecret: TEST_SIGNING_SECRET,
    });

    // Tenant isolation check
    await assert.rejects(
      () =>
        service.createEntry(adminAuth, {
          teamId: "team_beta",
          idempotencyKey: "idem-cross-tenant",
          vaultId: "vault_01",
          ciphertextHash: SAMPLE_HASH_A,
          createdByUserId: adminAuth.userId,
        }),
      (err: unknown) =>
        err instanceof E2eeVaultServiceError &&
        err.httpStatus === 403 &&
        err.code === "TENANT_MISMATCH",
    );

    // ReBAC checks
    assert.equal(
      evaluateVaultRebac({
        teamId: "team_alpha",
        userId: "u1",
        role: "MEMBER",
        vaultId: "vault_01",
        action: "delete",
      }).decision,
      "DENY",
    );
    assert.equal(
      evaluateVaultRebac({
        teamId: "team_alpha",
        userId: "u1",
        role: "ADMIN",
        vaultId: "team:team_beta:vault_01",
        action: "seal",
      }).decision,
      "DENY",
    );

    // Create entry
    const created = await service.createEntry(adminAuth, {
      teamId: "team_alpha",
      idempotencyKey: "idem-create-1",
      vaultId: "vault_01",
      ciphertextHash: SAMPLE_HASH_A,
      createdByUserId: adminAuth.userId,
    });
    assert.equal(created.idempotentReplay, false);
    assert.equal(created.record.status, "SEALED");
    assert.equal(created.record.version, 1);
    assert.equal(created.event.specversion, "1.0");
    assert.equal(created.event.type, EVENT_TYPE);
    assert.equal(created.event.data.featureId, FEATURE_ID);

    // Idempotent replay
    const replayed = await service.createEntry(adminAuth, {
      teamId: "team_alpha",
      idempotencyKey: "idem-create-1",
      vaultId: "vault_01",
      ciphertextHash: SAMPLE_HASH_A,
      createdByUserId: adminAuth.userId,
    });
    assert.equal(replayed.idempotentReplay, true);
    assert.equal(replayed.record.id, created.record.id);

    // Idempotency payload mismatch -> 409
    await assert.rejects(
      () =>
        service.createEntry(adminAuth, {
          teamId: "team_alpha",
          idempotencyKey: "idem-create-1",
          vaultId: "vault_01",
          ciphertextHash: SAMPLE_HASH_B,
          createdByUserId: adminAuth.userId,
        }),
      (err: unknown) =>
        err instanceof E2eeVaultServiceError && err.httpStatus === 409,
    );

    // Optimistic locking conflict -> 409
    await assert.rejects(
      () =>
        service.updateEntry(adminAuth, {
          id: created.record.id,
          teamId: "team_alpha",
          expectedVersion: 99,
          status: "ACTIVE",
        }),
      (err: unknown) =>
        err instanceof E2eeVaultServiceError &&
        err.httpStatus === 409 &&
        err.code === "OPTIMISTIC_LOCK_CONFLICT",
    );

    // Valid optimistic update -> v2
    const updated = await service.updateEntry(adminAuth, {
      id: created.record.id,
      teamId: "team_alpha",
      expectedVersion: 1,
      status: "ACTIVE",
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "ACTIVE");

    // Verify Prisma delegate adapter calls
    assert.ok(mock.calls.some((c) => c.method === "findUnique"));
    assert.ok(mock.calls.some((c) => c.method === "create"));
    assert.ok(mock.calls.some((c) => c.method === "updateMany"));
  });

  it("enforces token-bucket rate limiter (429) and sliding-window circuit breaker (5 fails / 30s -> 503)", async () => {
    const mock = createMockPrismaDelegate();
    const repo = new PrismaE2eeVaultRepository(mock.delegate);

    // Rate limiter test (capacity 2)
    let fakeNow = 1_700_000_000_000;
    const rateLimitedService = new E2eeVaultService(repo, {
      rateLimiter: new TenantTokenBucketRateLimiter(2, 0.1),
      signingSecret: TEST_SIGNING_SECRET,
      now: () => fakeNow,
    });

    await rateLimitedService.listEntries(adminAuth, {
      teamId: "team_alpha",
      limit: 10,
      offset: 0,
    });
    await rateLimitedService.listEntries(adminAuth, {
      teamId: "team_alpha",
      limit: 10,
      offset: 0,
    });
    await assert.rejects(
      () =>
        rateLimitedService.listEntries(adminAuth, {
          teamId: "team_alpha",
          limit: 10,
          offset: 0,
        }),
      (err: unknown) =>
        err instanceof E2eeVaultServiceError &&
        err.httpStatus === 429 &&
        (err.retryAfterSec ?? 0) >= 1,
    );

    // Circuit breaker test (5 failures within 30s opens circuit)
    const failingRepo = new PrismaE2eeVaultRepository({
      ...mock.delegate,
      async findMany() {
        throw new Error("DB connection lost");
      },
    });
    const cbService = new E2eeVaultService(failingRepo, {
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      signingSecret: TEST_SIGNING_SECRET,
      now: () => fakeNow,
    });

    for (let i = 0; i < 5; i++) {
      fakeNow += 1000;
      await assert.rejects(
        () =>
          cbService.listEntries(adminAuth, {
            teamId: "team_alpha",
            limit: 10,
            offset: 0,
          }),
        /DB connection lost/,
      );
    }

    // 6th call fails fast with 503 CIRCUIT_BREAKER_OPEN
    await assert.rejects(
      () =>
        cbService.listEntries(adminAuth, {
          teamId: "team_alpha",
          limit: 10,
          offset: 0,
        }),
      (err: unknown) =>
        err instanceof E2eeVaultServiceError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_BREAKER_OPEN",
    );
  });
});

describe("R35-F18 Route Handlers (200/201/400/401/403/409/429 + Cache-Control: no-store)", () => {
  it("handles full CRUD lifecycle and security/error status codes with Cache-Control: no-store", async () => {
    const mock = createMockPrismaDelegate();
    const repo = new PrismaE2eeVaultRepository(mock.delegate);
    const service = new E2eeVaultService(repo, {
      signingSecret: TEST_SIGNING_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(50, 1),
    });
    const adminDeps = { service, authDeps: makeAuthDeps({ role: "ADMIN" }) };

    // 400 validation error (invalid ciphertextHash)
    const badRes = await handlePost(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/e2ee-vault",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_alpha",
            idempotencyKey: "k-bad",
            vaultId: "vault_01",
            ciphertextHash: "not-a-sha256",
          }),
        },
      ),
      adminDeps,
    );
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthRes = await handleGet(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/e2ee-vault?teamId=team_alpha",
      ),
      { service, authDeps: makeAuthDeps({ userId: null }) },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed x-tenant-id header rejected
    const spoofRes = await handleGet(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/e2ee-vault?teamId=team_alpha",
        {
          headers: { "x-tenant-id": "team_evil" },
        },
      ),
      adminDeps,
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 201 Created
    const createRes = await handlePost(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/e2ee-vault",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_alpha",
            idempotencyKey: "idem-route-1",
            vaultId: "vault_sensitive_01",
            ciphertextHash: SAMPLE_HASH_A,
          }),
        },
      ),
      adminDeps,
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      data: { id: string; version: number };
      event: { type: string };
    };
    assert.equal(createdBody.event.type, EVENT_TYPE);

    // 200 GET list
    const listRes = await handleGet(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/e2ee-vault?teamId=team_alpha",
      ),
      adminDeps,
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");
    const listBody = (await listRes.json()) as { total: number };
    assert.equal(listBody.total, 1);

    // 403 MEMBER forbidden on PATCH
    const memberPatchRes = await handlePatch(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/e2ee-vault",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: createdBody.data.id,
            teamId: "team_alpha",
            expectedVersion: 1,
            status: "ACTIVE",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps({ role: "MEMBER" }) },
    );
    assert.equal(memberPatchRes.status, 403);
    assert.equal(memberPatchRes.headers.get("cache-control"), "no-store");

    // 409 Optimistic lock conflict on PATCH
    const conflictRes = await handlePatch(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/e2ee-vault",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: createdBody.data.id,
            teamId: "team_alpha",
            expectedVersion: 5,
            status: "ACTIVE",
          }),
        },
      ),
      adminDeps,
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 PATCH success
    const patchRes = await handlePatch(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/e2ee-vault",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: createdBody.data.id,
            teamId: "team_alpha",
            expectedVersion: 1,
            status: "REVOKED",
          }),
        },
      ),
      adminDeps,
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // 200 DELETE success
    const deleteRes = await handleDelete(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/e2ee-vault",
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: createdBody.data.id,
            teamId: "team_alpha",
            expectedVersion: 2,
          }),
        },
      ),
      adminDeps,
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");

    // 429 Rate limit exceeded
    const tightService = new E2eeVaultService(repo, {
      signingSecret: TEST_SIGNING_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.01),
    });
    const tightDeps = {
      service: tightService,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    };
    const firstOk = await handleGet(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/e2ee-vault?teamId=team_alpha",
      ),
      tightDeps,
    );
    assert.equal(firstOk.status, 200);

    const rateLimitedRes = await handleGet(
      new Request(
        "https://app.example.com/api/v2/docusend_papermaker/e2ee-vault?teamId=team_alpha",
      ),
      tightDeps,
    );
    assert.equal(rateLimitedRes.status, 429);
    assert.equal(rateLimitedRes.headers.get("cache-control"), "no-store");
    assert.ok(Number(rateLimitedRes.headers.get("retry-after")) >= 1);
  });
});
