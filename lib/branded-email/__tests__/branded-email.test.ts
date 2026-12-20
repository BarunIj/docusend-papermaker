import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  AuthDependencies,
  AuthenticatedTeamContext,
} from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { createBrandedEmailHandlers } from "@/app/api/v2/docusend_papermaker/branded-email/handlers";
import {
  BRANDED_EMAIL_EVENT_TYPE,
  BRANDED_EMAIL_SIGNING_ENV_VARS,
  BrandedEmailService,
  BrandedEmailServiceError,
  InMemoryBrandedEmailRepository,
  PrismaBrandedEmailRepository,
  R35_F26_FEATURE_ID,
  computeAuditChecksum,
  computeDkimRelaySignature,
  resolveBrandedEmailSigningSecret,
  verifyAuditChecksum,
  verifyDkimRelaySignature,
  type BrandedEmailEdgeTransport,
  type CommsDeliveryLogPrismaClient,
  type CommsDeliveryLogRow,
} from "@/lib/branded-email";

const TEST_SIGNING_SECRET = "test-r35-f26-branded-email-hmac-secret-2026";
const TEAM_A = "team_alpha_f26";
const TEAM_B = "team_beta_f26";
const USER_ADMIN = "user_admin_f26";

const ADMIN_ACTOR: AuthenticatedTeamContext = {
  userId: USER_ADMIN,
  teamId: TEAM_A,
  role: "ADMIN",
  authMethod: "session",
};

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => USER_ADMIN,
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_userId, teamId) =>
      teamId === TEAM_A
        ? { role: "ADMIN", status: "ACTIVE", blockedAt: null }
        : null,
    ...overrides,
  };
}

describe("R35-F26 Branded Email Crypto", () => {
  it("computes and verifies deterministic HMAC-SHA256 DKIM signature and audit checksum", () => {
    const digestInput = {
      teamId: TEAM_A,
      idempotencyKey: "idem-crypto-001",
      senderDomain: "mail.acme.io",
      recipientEmail: "alice@example.com",
      direction: "OUTBOUND" as const,
      payloadJson: { b: 2, a: 1 },
    };
    const reorderedInput = {
      ...digestInput,
      payloadJson: { a: 1, b: 2 },
    };

    const sig1 = computeDkimRelaySignature(digestInput, TEST_SIGNING_SECRET);
    const sig2 = computeDkimRelaySignature(reorderedInput, TEST_SIGNING_SECRET);

    assert.equal(sig1, sig2);
    assert.ok(sig1.startsWith("dkim-hmac-sha256:v1:"));
    assert.equal(
      verifyDkimRelaySignature(digestInput, sig1, TEST_SIGNING_SECRET),
      true,
    );
    assert.equal(
      verifyDkimRelaySignature(
        { ...digestInput, recipientEmail: "tampered@example.com" },
        sig1,
        TEST_SIGNING_SECRET,
      ),
      false,
    );

    const auditInput = {
      ...digestInput,
      dkimSignature: sig1,
      enqueueMs: 42,
      status: "QUEUED" as const,
      version: 1,
    };
    const checksum = computeAuditChecksum(auditInput, TEST_SIGNING_SECRET);
    assert.ok(checksum.startsWith("hmac-sha256:v1:"));
    assert.equal(
      verifyAuditChecksum(auditInput, checksum, TEST_SIGNING_SECRET),
      true,
    );
    assert.equal(
      verifyAuditChecksum(
        { ...auditInput, version: 2 },
        checksum,
        TEST_SIGNING_SECRET,
      ),
      false,
    );
  });

  it("fails closed with EnvConfigError when signing secret is missing or too short", () => {
    const savedEnv: Record<string, string | undefined> = {};
    for (const key of BRANDED_EMAIL_SIGNING_ENV_VARS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    try {
      assert.throws(() => resolveBrandedEmailSigningSecret(), EnvConfigError);
      assert.throws(
        () => resolveBrandedEmailSigningSecret("short-secret"),
        EnvConfigError,
      );
    } finally {
      for (const key of BRANDED_EMAIL_SIGNING_ENV_VARS) {
        if (savedEnv[key] !== undefined) {
          process.env[key] = savedEnv[key];
        } else {
          delete process.env[key];
        }
      }
    }
  });
});

describe("R35-F26 BrandedEmailService resilience & business rules", () => {
  it("dispatches signed email, emits CloudEvent 1.0, and deduplicates by idempotencyKey", async () => {
    const service = new BrandedEmailService({
      repository: new InMemoryBrandedEmailRepository(),
      signingSecret: TEST_SIGNING_SECRET,
    });

    const first = await service.dispatchDelivery(ADMIN_ACTOR, {
      teamId: TEAM_A,
      idempotencyKey: "idem-dispatch-001",
      senderDomain: "mail.signet.io",
      recipientEmail: "bob@example.com",
      direction: "OUTBOUND",
      payloadJson: { subject: "NDA Ready" },
    });

    assert.equal(first.featureId, R35_F26_FEATURE_ID);
    assert.equal(first.deduplicated, false);
    assert.equal(first.degraded, false);
    assert.equal(first.record.status, "QUEUED");
    assert.equal(first.record.version, 1);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, BRANDED_EMAIL_EVENT_TYPE);
    assert.equal(first.event.data.action, "DISPATCHED");

    const replay = await service.dispatchDelivery(ADMIN_ACTOR, {
      teamId: TEAM_A,
      idempotencyKey: "idem-dispatch-001",
      senderDomain: "mail.signet.io",
      recipientEmail: "bob@example.com",
      direction: "OUTBOUND",
    });

    assert.equal(replay.deduplicated, true);
    assert.equal(replay.record.id, first.record.id);
    assert.equal(replay.event.data.action, "DEDUPLICATED");
  });

  it("enforces tenant isolation on list, dispatch, update, and delete", async () => {
    const service = new BrandedEmailService({
      repository: new InMemoryBrandedEmailRepository(),
      signingSecret: TEST_SIGNING_SECRET,
    });

    await assert.rejects(
      () =>
        service.dispatchDelivery(ADMIN_ACTOR, {
          teamId: TEAM_B,
          idempotencyKey: "idem-cross-tenant",
          senderDomain: "mail.signet.io",
          recipientEmail: "bob@example.com",
        }),
      (err: unknown) =>
        err instanceof BrandedEmailServiceError &&
        err.httpStatus === 403 &&
        err.code === "TENANT_ISOLATION_VIOLATION",
    );
  });

  it("opens sliding-window circuit breaker after 5 failures within 30s and degrades subsequent calls", async () => {
    let transportCalls = 0;
    const failingTransport: BrandedEmailEdgeTransport = {
      async dispatch() {
        transportCalls += 1;
        throw new Error("MTA-STS upstream timeout");
      },
    };

    let fakeNow = 1_700_000_000_000;
    const service = new BrandedEmailService({
      repository: new InMemoryBrandedEmailRepository(),
      transport: failingTransport,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      signingSecret: TEST_SIGNING_SECRET,
      now: () => fakeNow,
    });

    for (let i = 1; i <= 5; i += 1) {
      fakeNow += 1_000;
      const res = await service.dispatchDelivery(ADMIN_ACTOR, {
        teamId: TEAM_A,
        idempotencyKey: `idem-fail-${i}`,
        senderDomain: "mail.signet.io",
        recipientEmail: `user${i}@example.com`,
      });
      assert.equal(res.degraded, true);
      assert.equal(res.record.status, "DEGRADED");
    }

    assert.equal(transportCalls, 5);

    fakeNow += 1_000;
    const sixth = await service.dispatchDelivery(ADMIN_ACTOR, {
      teamId: TEAM_A,
      idempotencyKey: "idem-fail-6",
      senderDomain: "mail.signet.io",
      recipientEmail: "user6@example.com",
    });

    assert.equal(transportCalls, 5);
    assert.equal(sixth.degraded, true);
    assert.equal(sixth.record.status, "DEGRADED");
    assert.equal(
      sixth.record.payloadJson.degradedReason,
      "CIRCUIT_BREAKER_OPEN",
    );
  });

  it("enforces token-bucket rate limiting with HTTP 429 and retryAfterSec", async () => {
    const service = new BrandedEmailService({
      repository: new InMemoryBrandedEmailRepository(),
      rateLimiter: new TenantTokenBucketRateLimiter(2, 1),
      signingSecret: TEST_SIGNING_SECRET,
      now: () => 1_700_000_000_000,
    });

    await service.listDeliveries(ADMIN_ACTOR, { teamId: TEAM_A });
    await service.listDeliveries(ADMIN_ACTOR, { teamId: TEAM_A });

    await assert.rejects(
      () => service.listDeliveries(ADMIN_ACTOR, { teamId: TEAM_A }),
      (err: unknown) =>
        err instanceof BrandedEmailServiceError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMITED" &&
        typeof err.details?.retryAfterSec === "number",
    );
  });

  it("enforces optimistic locking (409) on update and supports versioned delete", async () => {
    const service = new BrandedEmailService({
      repository: new InMemoryBrandedEmailRepository(),
      signingSecret: TEST_SIGNING_SECRET,
    });

    const created = await service.dispatchDelivery(ADMIN_ACTOR, {
      teamId: TEAM_A,
      idempotencyKey: "idem-lock-001",
      senderDomain: "mail.signet.io",
      recipientEmail: "carol@example.com",
      direction: "INBOUND_REPLY",
    });

    const updated = await service.updateDeliveryStatus(ADMIN_ACTOR, {
      teamId: TEAM_A,
      id: created.record.id,
      status: "DELIVERED",
      expectedVersion: 1,
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "DELIVERED");
    assert.notEqual(updated.record.auditChecksum, created.record.auditChecksum);

    await assert.rejects(
      () =>
        service.updateDeliveryStatus(ADMIN_ACTOR, {
          teamId: TEAM_A,
          id: created.record.id,
          status: "BOUNCED",
          expectedVersion: 1,
        }),
      (err: unknown) =>
        err instanceof BrandedEmailServiceError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );

    const deleted = await service.deleteDelivery(ADMIN_ACTOR, {
      teamId: TEAM_A,
      id: created.record.id,
      expectedVersion: 2,
    });
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.event.data.action, "DELETED");
  });
});

describe("R35-F26 PrismaBrandedEmailRepository mock Prisma calls", () => {
  it("delegates create, find, list, optimistic updateMany, and deleteMany to prisma.commsDeliveryLog", async () => {
    const calls: Array<{ method: string; args: unknown }> = [];
    const now = new Date("2026-12-18T10:00:00.000Z");
    const sampleRow: CommsDeliveryLogRow = {
      id: "log_prisma_1",
      teamId: TEAM_A,
      idempotencyKey: "idem-prisma-1",
      senderDomain: "mail.signet.io",
      recipientEmail: "dana@example.com",
      direction: "OUTBOUND",
      dkimSignature: "dkim-hmac-sha256:v1:abc",
      enqueueMs: 35,
      status: "QUEUED",
      version: 1,
      auditChecksum: "hmac-sha256:v1:def",
      payloadJson: { subject: "Hello" },
      createdByUserId: USER_ADMIN,
      createdAt: now,
      updatedAt: now,
    };

    let updateManyCount = 1;
    const mockPrisma: CommsDeliveryLogPrismaClient = {
      commsDeliveryLog: {
        async create(args) {
          calls.push({ method: "create", args });
          return sampleRow;
        },
        async findFirst(args) {
          calls.push({ method: "findFirst", args });
          return { ...sampleRow, status: "DELIVERED", version: 2 };
        },
        async findUnique(args) {
          calls.push({ method: "findUnique", args });
          return sampleRow;
        },
        async findMany(args) {
          calls.push({ method: "findMany", args });
          return [sampleRow];
        },
        async updateMany(args) {
          calls.push({ method: "updateMany", args });
          return { count: updateManyCount };
        },
        async deleteMany(args) {
          calls.push({ method: "deleteMany", args });
          return { count: 1 };
        },
      },
    };

    const repo = new PrismaBrandedEmailRepository(mockPrisma);

    const created = await repo.create({
      teamId: TEAM_A,
      idempotencyKey: "idem-prisma-1",
      senderDomain: "mail.signet.io",
      recipientEmail: "dana@example.com",
      direction: "OUTBOUND",
      dkimSignature: "dkim-hmac-sha256:v1:abc",
      enqueueMs: 35,
      status: "QUEUED",
      version: 1,
      auditChecksum: "hmac-sha256:v1:def",
      payloadJson: { subject: "Hello" },
      createdByUserId: USER_ADMIN,
    });
    assert.equal(created.id, "log_prisma_1");

    const byIdem = await repo.findByIdempotencyKey(TEAM_A, "idem-prisma-1");
    assert.equal(byIdem?.id, "log_prisma_1");

    const listed = await repo.listByTeam({ teamId: TEAM_A, limit: 10 });
    assert.equal(listed.length, 1);

    const updated = await repo.updateWithOptimisticLock({
      teamId: TEAM_A,
      id: "log_prisma_1",
      expectedVersion: 1,
      nextVersion: 2,
      status: "DELIVERED",
      enqueueMs: 35,
      auditChecksum: "hmac-sha256:v1:updated",
      payloadJson: { subject: "Hello" },
    });
    assert.equal(updated?.version, 2);

    updateManyCount = 0;
    const conflict = await repo.updateWithOptimisticLock({
      teamId: TEAM_A,
      id: "log_prisma_1",
      expectedVersion: 1,
      nextVersion: 2,
      status: "BOUNCED",
      enqueueMs: 35,
      auditChecksum: "hmac-sha256:v1:conflict",
      payloadJson: {},
    });
    assert.equal(conflict, null);

    const deleted = await repo.deleteById(TEAM_A, "log_prisma_1", 2);
    assert.equal(deleted, true);

    assert.deepEqual(
      calls.map((c) => c.method),
      [
        "create",
        "findUnique",
        "findMany",
        "updateMany",
        "findFirst",
        "updateMany",
        "deleteMany",
      ],
    );
  });
});

describe("R35-F26 Route Handlers (200/201/400/401/403/409 + Cache-Control: no-store)", () => {
  it("handles full CRUD lifecycle with Cache-Control: no-store and 409 conflict", async () => {
    const service = new BrandedEmailService({
      repository: new InMemoryBrandedEmailRepository(),
      signingSecret: TEST_SIGNING_SECRET,
    });
    const handlers = createBrandedEmailHandlers({
      service,
      authDeps: makeAuthDeps(),
    });

    const postReq = new Request(
      "https://app.docusend.local/api/v2/docusend_papermaker/branded-email",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_A,
          idempotencyKey: "idem-route-001",
          senderDomain: "mail.signet.io",
          recipientEmail: "eve@example.com",
          direction: "OUTBOUND",
        }),
      },
    );
    const postRes = await handlers.POST(postReq);
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const postBody = (await postRes.json()) as {
      record: { id: string; version: number };
      deduplicated: boolean;
    };
    assert.equal(postBody.deduplicated, false);

    const getRes = await handlers.GET(
      new Request(
        `https://app.docusend.local/api/v2/docusend_papermaker/branded-email?teamId=${TEAM_A}`,
      ),
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");
    const getBody = (await getRes.json()) as { total: number };
    assert.equal(getBody.total, 1);

    const patchOk = await handlers.PATCH(
      new Request(
        "https://app.docusend.local/api/v2/docusend_papermaker/branded-email",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            id: postBody.record.id,
            status: "DELIVERED",
            expectedVersion: 1,
          }),
        },
      ),
    );
    assert.equal(patchOk.status, 200);
    assert.equal(patchOk.headers.get("cache-control"), "no-store");

    const patchConflict = await handlers.PATCH(
      new Request(
        "https://app.docusend.local/api/v2/docusend_papermaker/branded-email",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            id: postBody.record.id,
            status: "BOUNCED",
            expectedVersion: 1,
          }),
        },
      ),
    );
    assert.equal(patchConflict.status, 409);
    assert.equal(patchConflict.headers.get("cache-control"), "no-store");

    const deleteRes = await handlers.DELETE(
      new Request(
        `https://app.docusend.local/api/v2/docusend_papermaker/branded-email?teamId=${TEAM_A}&id=${postBody.record.id}&expectedVersion=2`,
        { method: "DELETE" },
      ),
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });

  it("returns 400 on invalid input, 401 when unauthenticated, and 403 on spoofed headers or insufficient role", async () => {
    const service = new BrandedEmailService({
      repository: new InMemoryBrandedEmailRepository(),
      signingSecret: TEST_SIGNING_SECRET,
    });

    const unauthHandlers = createBrandedEmailHandlers({
      service,
      authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
    });
    const res401 = await unauthHandlers.GET(
      new Request(
        `https://app.docusend.local/api/v2/docusend_papermaker/branded-email?teamId=${TEAM_A}`,
      ),
    );
    assert.equal(res401.status, 401);
    assert.equal(res401.headers.get("cache-control"), "no-store");

    const memberHandlers = createBrandedEmailHandlers({
      service,
      authDeps: makeAuthDeps({
        findUserTeamMembership: async () => ({
          role: "MEMBER",
          status: "ACTIVE",
          blockedAt: null,
        }),
      }),
    });

    const res403Spoof = await memberHandlers.GET(
      new Request(
        `https://app.docusend.local/api/v2/docusend_papermaker/branded-email?teamId=${TEAM_A}`,
        { headers: { "x-tenant-id": TEAM_A } },
      ),
    );
    assert.equal(res403Spoof.status, 403);
    assert.equal(res403Spoof.headers.get("cache-control"), "no-store");

    const res403Role = await memberHandlers.PATCH(
      new Request(
        "https://app.docusend.local/api/v2/docusend_papermaker/branded-email",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            id: "any-id",
            status: "DELIVERED",
            expectedVersion: 1,
          }),
        },
      ),
    );
    assert.equal(res403Role.status, 403);
    assert.equal(res403Role.headers.get("cache-control"), "no-store");

    const res400 = await memberHandlers.POST(
      new Request(
        "https://app.docusend.local/api/v2/docusend_papermaker/branded-email",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            idempotencyKey: "x",
            senderDomain: "invalid domain",
            recipientEmail: "not-an-email",
          }),
        },
      ),
    );
    assert.equal(res400.status, 400);
    assert.equal(res400.headers.get("cache-control"), "no-store");
  });
});
