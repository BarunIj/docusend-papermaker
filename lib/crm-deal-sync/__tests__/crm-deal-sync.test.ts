import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { type AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  handleDeleteCrmDealSync,
  handleGetCrmDealSync,
  handlePatchCrmDealSync,
  handlePostCrmDealSync,
} from "@/app/api/v2/docusend_papermaker/crm-deal-sync/handlers";
import {
  computeCanonicalEmailHash,
  CrmDealSyncService,
  InMemoryCrmDealSyncRepository,
  maskEmailAddress,
  PrismaCrmDealSyncRepository,
  signWebhookPayloadHex,
} from "@/lib/crm-deal-sync";

const TEST_SECRET = "test-crm-deal-sync-signing-secret-123456";
const TEAM_A = "team_alpha";
const TEAM_B = "team_beta";

function createAuthDeps(
  overrides?: Partial<AuthDependencies>,
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (userId, teamId) => {
      if (userId === "user_1" && teamId === TEAM_A) {
        return { role: "ADMIN", status: "ACTIVE", blockedAt: null };
      }
      return null;
    },
    ...(overrides ?? {}),
  };
}

describe("R35-F72 Bidirectional CRM Deal-Stage & Contact Sync", () => {
  const prevCrmSecret = process.env.CRM_DEAL_SYNC_SECRET;
  const prevDocuSecret = process.env.DOCUSEND_SIGNING_SECRET;
  const prevNextAuthSecret = process.env.NEXTAUTH_SECRET;

  beforeEach(() => {
    process.env.CRM_DEAL_SYNC_SECRET = TEST_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
  });

  afterEach(() => {
    if (prevCrmSecret === undefined) delete process.env.CRM_DEAL_SYNC_SECRET;
    else process.env.CRM_DEAL_SYNC_SECRET = prevCrmSecret;
    if (prevDocuSecret === undefined)
      delete process.env.DOCUSEND_SIGNING_SECRET;
    else process.env.DOCUSEND_SIGNING_SECRET = prevDocuSecret;
    if (prevNextAuthSecret === undefined) delete process.env.NEXTAUTH_SECRET;
    else process.env.NEXTAUTH_SECRET = prevNextAuthSecret;
  });

  it("exports PrismaCrmDealSyncRepository implementing all repository methods", () => {
    const repo = new PrismaCrmDealSyncRepository();
    assert.equal(typeof repo.listByTeam, "function");
    assert.equal(typeof repo.findById, "function");
    assert.equal(typeof repo.findByCanonicalDeal, "function");
    assert.equal(typeof repo.findByIdempotencyKey, "function");
    assert.equal(typeof repo.create, "function");
    assert.equal(typeof repo.updateByIdOptimistic, "function");
    assert.equal(typeof repo.softDeleteCascading, "function");
    assert.equal(typeof repo.appendUsageEvent, "function");
    assert.equal(typeof repo.listUsageEvents, "function");
  });

  it("enforces fail-closed auth (401 unauthenticated, 403 spoofed header & cross-tenant)", async () => {
    const service = new CrmDealSyncService({
      repository: new InMemoryCrmDealSyncRepository(),
    });

    const unauthReq = new Request(
      `http://localhost/api/v2/docusend_papermaker/crm-deal-sync?teamId=${TEAM_A}`,
      { method: "GET" },
    );
    const unauthRes = await handleGetCrmDealSync(unauthReq, {
      service,
      authDeps: createAuthDeps({ getSessionUserId: async () => null }),
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    const spoofedReq = new Request(
      `http://localhost/api/v2/docusend_papermaker/crm-deal-sync?teamId=${TEAM_A}`,
      {
        method: "GET",
        headers: { "x-tenant-id": TEAM_B },
      },
    );
    const spoofedRes = await handleGetCrmDealSync(spoofedReq, {
      service,
      authDeps: createAuthDeps(),
    });
    assert.equal(spoofedRes.status, 403);

    const crossTenantReq = new Request(
      `http://localhost/api/v2/docusend_papermaker/crm-deal-sync?teamId=${TEAM_B}`,
      { method: "GET" },
    );
    const crossTenantRes = await handleGetCrmDealSync(crossTenantReq, {
      service,
      authDeps: createAuthDeps(),
    });
    assert.equal(crossTenantRes.status, 403);
  });

  it("returns 400 on Zod validation failures", async () => {
    const service = new CrmDealSyncService({
      repository: new InMemoryCrmDealSyncRepository(),
    });
    const req = new Request(
      "http://localhost/api/v2/docusend_papermaker/crm-deal-sync",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_A,
          dealId: "deal_1",
          contactEmail: "not-an-email",
          dealStage: "",
        }),
      },
    );
    const res = await handlePostCrmDealSync(req, {
      service,
      authDeps: createAuthDeps(),
    });
    assert.equal(res.status, 400);
    const payload = (await res.json()) as { code: string };
    assert.equal(payload.code, "VALIDATION_ERROR");
  });

  it("deduplicates contacts by canonical email hash and redacts non-allowlisted PII", async () => {
    const repo = new InMemoryCrmDealSyncRepository();
    const service = new CrmDealSyncService({ repository: repo });

    const first = await service.upsertDealContactSync({
      teamId: TEAM_A,
      actorId: "user_1",
      dealId: "deal_100",
      contactEmail: "  Alice.Smith@Example.COM ",
      dealStage: "QUALIFIED",
      piiFields: {
        firstName: "Alice",
        company: "Acme Corp",
        ssn: "123-45-6789",
        creditCard: "4111-1111",
      },
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.record.version, 1);
    assert.equal(
      first.record.canonicalEmailHash,
      computeCanonicalEmailHash("alice.smith@example.com"),
    );
    assert.equal(
      first.record.contactEmailMasked,
      maskEmailAddress("alice.smith@example.com"),
    );
    assert.deepEqual(first.record.piiMappingJson, {
      company: "Acme Corp",
      firstName: "Alice",
    });
    assert.deepEqual(first.redactedFields, ["creditCard", "ssn"]);
    assert.equal(first.cloudEvent.specversion, "1.0");
    assert.ok(
      first.record.healthNotesJson.some(
        (n) => n.rule === "R38" && n.code === "R38_PII_FIELDS_REDACTED",
      ),
    );

    const second = await service.upsertDealContactSync({
      teamId: TEAM_A,
      actorId: "user_1",
      dealId: "deal_100",
      contactEmail: "alice.smith@example.com",
      dealStage: "NEGOTIATION",
      piiFields: { firstName: "Alice", company: "Acme Corp" },
    });
    assert.equal(second.deduplicated, true);
    assert.equal(second.record.id, first.record.id);
    assert.equal(second.record.version, 2);
    assert.equal(second.record.dealStage, "NEGOTIATION");

    const all = await repo.listByTeam({ teamId: TEAM_A });
    assert.equal(all.length, 1);
  });

  it("verifies HMAC-SHA256 webhook signature and rejects tampered payloads", async () => {
    const service = new CrmDealSyncService({
      repository: new InMemoryCrmDealSyncRepository(),
    });
    const body = JSON.stringify({
      teamId: TEAM_A,
      provider: "HUBSPOT",
      dealId: "deal_wh_1",
      contactEmail: "bob@example.com",
      dealStage: "CONTRACT_SENT",
    });
    const validSig = signWebhookPayloadHex(body, TEST_SECRET);

    const badReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/crm-deal-sync",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-crm-webhook-signature": `sha256=${"0".repeat(64)}`,
        },
        body,
      },
    );
    const badRes = await handlePostCrmDealSync(badReq, {
      service,
      authDeps: createAuthDeps(),
    });
    assert.equal(badRes.status, 401);

    const goodReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/crm-deal-sync",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-crm-webhook-signature": `sha256=${validSig}`,
        },
        body,
      },
    );
    const goodRes = await handlePostCrmDealSync(goodReq, {
      service,
      authDeps: createAuthDeps(),
    });
    assert.equal(goodRes.status, 201);
  });

  it("returns 409 on optimistic locking version mismatch", async () => {
    const service = new CrmDealSyncService({
      repository: new InMemoryCrmDealSyncRepository(),
    });
    const created = await service.upsertDealContactSync({
      teamId: TEAM_A,
      actorId: "user_1",
      dealId: "deal_opt",
      contactEmail: "carol@example.com",
      dealStage: "DISCOVERY",
    });

    const patchReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/crm-deal-sync",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_A,
          id: created.record.id,
          version: 99,
          dealStage: "CLOSED_WON",
        }),
      },
    );
    const res = await handlePatchCrmDealSync(patchReq, {
      service,
      authDeps: createAuthDeps(),
    });
    assert.equal(res.status, 409);
  });

  it("returns 429 when adaptive token-bucket rate limit is exceeded", async () => {
    const service = new CrmDealSyncService({
      repository: new InMemoryCrmDealSyncRepository(),
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0),
    });

    const first = await handleGetCrmDealSync(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/crm-deal-sync?teamId=${TEAM_A}`,
      ),
      { service, authDeps: createAuthDeps() },
    );
    assert.equal(first.status, 200);

    const second = await handleGetCrmDealSync(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/crm-deal-sync?teamId=${TEAM_A}`,
      ),
      { service, authDeps: createAuthDeps() },
    );
    assert.equal(second.status, 429);
  });

  it("returns 503 when per-tenant sliding-window circuit breaker opens", async () => {
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const service = new CrmDealSyncService({
      repository: new InMemoryCrmDealSyncRepository(),
      circuitBreaker: breaker,
    });

    for (let i = 0; i < 5; i++) {
      service.recordTenantFailure(TEAM_A);
    }
    assert.equal(service.isTenantDegraded(TEAM_A), true);
    assert.equal(service.isTenantDegraded(TEAM_B), false);

    const req = new Request(
      "http://localhost/api/v2/docusend_papermaker/crm-deal-sync",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_A,
          dealId: "deal_cb",
          contactEmail: "dave@example.com",
          dealStage: "QUALIFIED",
        }),
      },
    );
    const res = await handlePostCrmDealSync(req, {
      service,
      authDeps: createAuthDeps(),
    });
    assert.equal(res.status, 503);
  });

  it("fails closed with 500 EnvConfigError when signing secret is missing", async () => {
    delete process.env.CRM_DEAL_SYNC_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    const service = new CrmDealSyncService({
      repository: new InMemoryCrmDealSyncRepository(),
    });
    const req = new Request(
      "http://localhost/api/v2/docusend_papermaker/crm-deal-sync",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_A,
          dealId: "deal_nosecret",
          contactEmail: "eve@example.com",
          dealStage: "QUALIFIED",
        }),
      },
    );
    const res = await handlePostCrmDealSync(req, {
      service,
      authDeps: createAuthDeps(),
    });
    assert.equal(res.status, 500);
    const payload = (await res.json()) as { code: string };
    assert.equal(payload.code, "ENV_CONFIG_ERROR");
  });

  it("cascades delete to usage events and prevents resurrection on upsert", async () => {
    const repo = new InMemoryCrmDealSyncRepository();
    const service = new CrmDealSyncService({ repository: repo });

    const created = await service.upsertDealContactSync({
      teamId: TEAM_A,
      actorId: "user_1",
      dealId: "deal_del",
      contactEmail: "frank@example.com",
      dealStage: "CLOSED_LOST",
      idempotencyKey: "idem_del_1",
    });
    assert.equal(
      (await repo.listUsageEvents(TEAM_A, created.record.id)).length,
      1,
    );

    const delRes = await handleDeleteCrmDealSync(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/crm-deal-sync?teamId=${TEAM_A}&id=${created.record.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps: createAuthDeps() },
    );
    assert.equal(delRes.status, 200);
    assert.equal(
      (await repo.listUsageEvents(TEAM_A, created.record.id)).length,
      0,
    );

    await assert.rejects(
      () =>
        service.upsertDealContactSync({
          teamId: TEAM_A,
          actorId: "user_1",
          dealId: "deal_del",
          contactEmail: "frank@example.com",
          dealStage: "QUALIFIED",
        }),
      (err: unknown) =>
        err instanceof Error &&
        "httpStatus" in err &&
        (err as { httpStatus: number }).httpStatus === 409,
    );
  });
});
