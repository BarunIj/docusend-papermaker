import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ANNUAL_PLAN_PRICE_CENTS,
  computeHmacSha256Hex,
  DEFAULT_PRICE_CENTS,
  DEFAULT_SKU_CODE,
  DealPassError,
  DealPassMeteringService,
  EnvConfigError,
  InMemoryDealPassRepository,
  PASS_DURATION_MS,
  PrismaDealPassRepository,
  resolveSigningSecret,
  type DealPassRepository,
} from "../index";
import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
  type DealPassHandlerDeps,
} from "../../../app/api/v2/docusend_papermaker/deal-pass-metering/handlers";

const TEST_SECRET = "test_signing_secret_r35_f73_hmac_key_2026";
const TEAM_A = "team_alpha";
const TEAM_B = "team_beta";

function makeAuthDeps(overrides?: {
  sessionUserId?: string | null;
  role?: string;
  teamId?: string;
  status?: string;
}): DealPassHandlerDeps["authDeps"] {
  const sessionUserId =
    overrides?.sessionUserId === undefined ? "user_1" : overrides.sessionUserId;
  const memberTeam = overrides?.teamId ?? TEAM_A;
  const role = overrides?.role ?? "ADMIN";
  const status = overrides?.status ?? "ACTIVE";

  return {
    getSessionUserId: async () => sessionUserId,
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (userId, teamId) => {
      if (userId === sessionUserId && teamId === memberTeam) {
        return { role, status, blockedAt: null };
      }
      return null;
    },
  };
}

describe("R35-F73 Per-Deal 90-Day Pass & Usage Metering Hook", () => {
  it("exports PrismaDealPassRepository with full repository contract", () => {
    const repo = new PrismaDealPassRepository();
    assert.equal(typeof repo.listPassesByTeam, "function");
    assert.equal(typeof repo.listUsageEventsByTeam, "function");
    assert.equal(typeof repo.findPassById, "function");
    assert.equal(typeof repo.findPassByIdempotencyKey, "function");
    assert.equal(typeof repo.findUsageEventByIdempotencyKey, "function");
    assert.equal(typeof repo.createPassWithEvent, "function");
    assert.equal(typeof repo.createUsageEvent, "function");
    assert.equal(typeof repo.updatePassOptimistic, "function");
    assert.equal(typeof repo.deletePassCascade, "function");
  });

  it("fails closed with EnvConfigError (500) when signing secrets are missing", async () => {
    assert.throws(
      () =>
        resolveSigningSecret(
          ["DEAL_PASS_SECRET", "DOCUSEND_SIGNING_SECRET", "NEXTAUTH_SECRET"],
          {},
        ),
      (err: unknown) => err instanceof EnvConfigError && err.httpStatus === 500,
    );

    const repo = new InMemoryDealPassRepository();
    const service = new DealPassMeteringService(repo, { env: {} });
    const res = await handlePost(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/deal-pass-metering",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            dealId: "deal_no_secret",
            idempotencyKey: "idem_no_secret",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(res.status, 500);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    const json = await res.json();
    assert.equal(json.error, "ENV_CONFIG_ERROR");
  });

  it("enforces real requireTeamAuth (401 unauthenticated, 403 spoofed header, 403 non-member)", async () => {
    const repo = new InMemoryDealPassRepository();
    const service = new DealPassMeteringService(repo, {
      signingSecret: TEST_SECRET,
    });

    // 401 unauthenticated
    const unauth = await handleGet(
      new Request(
        `https://example.com/api/v2/docusend_papermaker/deal-pass-metering?teamId=${TEAM_A}`,
      ),
      { service, authDeps: makeAuthDeps({ sessionUserId: null }) },
    );
    assert.equal(unauth.status, 401);

    // 403 spoofed header rejected
    const spoofed = await handleGet(
      new Request(
        `https://example.com/api/v2/docusend_papermaker/deal-pass-metering?teamId=${TEAM_A}`,
        { headers: { "x-tenant-id": TEAM_B } },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(spoofed.status, 403);

    // 403 non-member
    const crossTenant = await handleGet(
      new Request(
        `https://example.com/api/v2/docusend_papermaker/deal-pass-metering?teamId=${TEAM_B}`,
      ),
      { service, authDeps: makeAuthDeps({ teamId: TEAM_A }) },
    );
    assert.equal(crossTenant.status, 403);
  });

  it("rejects invalid payloads with Zod 400", async () => {
    const repo = new InMemoryDealPassRepository();
    const service = new DealPassMeteringService(repo, {
      signingSecret: TEST_SECRET,
    });

    const badGet = await handleGet(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/deal-pass-metering",
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(badGet.status, 400);

    const badPost = await handlePost(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/deal-pass-metering",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ teamId: TEAM_A }),
        },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(badPost.status, 400);
    const json = await badPost.json();
    assert.equal(json.error, "VALIDATION_ERROR");
  });

  it("creates $249 90-day pass, deduplicates by Idempotency-Key, and prevents double upgrade credit", async () => {
    const baseTime = new Date("2026-12-19T12:00:00.000Z");
    let now = baseTime;
    const repo = new InMemoryDealPassRepository();
    const service = new DealPassMeteringService(repo, {
      signingSecret: TEST_SECRET,
      clock: () => now,
    });

    const createReqBody = {
      teamId: TEAM_A,
      dealId: "deal_249_01",
      invoiceProviderRef: "in_inv_98765",
      idempotencyKey: "idem_create_1",
    };

    const res1 = await handlePost(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/deal-pass-metering",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(createReqBody),
        },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(res1.status, 201);
    const body1 = await res1.json();
    assert.equal(body1.pass.skuCode, DEFAULT_SKU_CODE);
    assert.equal(body1.pass.priceCents, DEFAULT_PRICE_CENTS);
    assert.equal(body1.pass.annualUpgradeCreditCents, DEFAULT_PRICE_CENTS);
    assert.equal(
      new Date(body1.pass.expiresAt).getTime() -
        new Date(body1.pass.startsAt).getTime(),
      PASS_DURATION_MS,
    );

    // Duplicate idempotency key returns 200 without creating a second pass
    const res2 = await handlePost(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/deal-pass-metering",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(createReqBody),
        },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(res2.status, 200);
    const body2 = await res2.json();
    assert.equal(body2.deduplicated, true);
    assert.equal(body2.pass.id, body1.pass.id);

    // Optimistic lock mismatch -> 409
    const conflictRes = await handlePatch(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/deal-pass-metering",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            action: "UPGRADE_TO_ANNUAL",
            passId: body1.pass.id,
            version: 99,
            idempotencyKey: "idem_upgrade_stale",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(conflictRes.status, 409);

    // Upgrade to annual applies full $249 credit and zeroes remaining credit
    const upgradeRes = await handlePatch(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/deal-pass-metering",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            action: "UPGRADE_TO_ANNUAL",
            passId: body1.pass.id,
            version: 1,
            idempotencyKey: "idem_upgrade_1",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(upgradeRes.status, 200);
    const upgradeBody = await upgradeRes.json();
    assert.equal(upgradeBody.pass.status, "UPGRADED_TO_ANNUAL");
    assert.equal(upgradeBody.pass.annualUpgradeCreditCents, 0);
    assert.equal(upgradeBody.appliedCreditCents, DEFAULT_PRICE_CENTS);
    assert.equal(
      upgradeBody.effectiveAnnualPriceCents,
      ANNUAL_PLAN_PRICE_CENTS - DEFAULT_PRICE_CENTS,
    );

    // Second upgrade attempt is blocked (409) preventing credit cannibalization
    const doubleUpgrade = await handlePatch(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/deal-pass-metering",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            action: "UPGRADE_TO_ANNUAL",
            passId: body1.pass.id,
            version: 2,
            idempotencyKey: "idem_upgrade_2",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(doubleUpgrade.status, 409);
    now = new Date(baseTime.getTime() + 1000);
    assert.ok(now);
  });

  it("enforces PCI-free payloads and rejects raw PAN/CVV with 400", async () => {
    const repo = new InMemoryDealPassRepository();
    const service = new DealPassMeteringService(repo, {
      signingSecret: TEST_SECRET,
    });

    const cvvRes = await handlePost(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/deal-pass-metering",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            dealId: "deal_pci_1",
            metadata: { cvv: "123" },
          }),
        },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(cvvRes.status, 400);
    const cvvJson = await cvvRes.json();
    assert.equal(cvvJson.error, "PCI_DATA_FORBIDDEN");

    const panRes = await handlePost(
      new Request(
        "https://example.com/api/v2/docusend_papermaker/deal-pass-metering",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: TEAM_A,
            dealId: "deal_pci_2",
            metadata: { note: "charged 4111 1111 1111 1111" },
          }),
        },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(panRes.status, 400);
    const panJson = await panRes.json();
    assert.equal(panJson.error, "PCI_DATA_FORBIDDEN");
  });

  it("verifies Invoice Ninja R20 HMAC-SHA256 webhook signatures", async () => {
    const repo = new InMemoryDealPassRepository();
    const service = new DealPassMeteringService(repo, {
      signingSecret: TEST_SECRET,
    });
    const created = await service.createPass(TEAM_A, "user_1", {
      dealId: "deal_webhook_1",
      invoiceProviderRef: "in_wh_1",
      idempotencyKey: "idem_wh_create",
    });

    const payload = JSON.stringify({
      event: "invoice.paid",
      invoiceId: "in_wh_1",
    });
    const validSig = computeHmacSha256Hex(payload, TEST_SECRET);

    const ok = await service.recordUsage(TEAM_A, "user_1", {
      passId: created.pass.id,
      idempotencyKey: "idem_wh_ok",
      webhookPayload: payload,
      webhookSignatureHex: validSig,
    });
    assert.equal(ok.event.eventType, "WEBHOOK_VERIFIED");

    await assert.rejects(
      () =>
        service.recordUsage(TEAM_A, "user_1", {
          passId: created.pass.id,
          idempotencyKey: "idem_wh_bad",
          webhookPayload: payload,
          webhookSignatureHex: "0".repeat(64),
        }),
      (err: unknown) =>
        err instanceof DealPassError &&
        err.httpStatus === 400 &&
        err.code === "INVALID_WEBHOOK_SIGNATURE",
    );
  });

  it("enforces adaptive token-bucket rate limit (429)", async () => {
    const repo = new InMemoryDealPassRepository();
    const service = new DealPassMeteringService(repo, {
      signingSecret: TEST_SECRET,
      rateLimitMaxTokens: 2,
      rateLimitRefillPerSecond: 0,
    });

    await service.getStatus(TEAM_A);
    await service.getStatus(TEAM_A);
    await assert.rejects(
      () => service.getStatus(TEAM_A),
      (err: unknown) =>
        err instanceof DealPassError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMITED",
    );
  });

  it("opens per-tenant sliding-window circuit breaker after 5 failures (503)", async () => {
    const base = new InMemoryDealPassRepository();
    const failingRepo: DealPassRepository = {
      listPassesByTeam: async () => {
        throw new Error("DB connection lost");
      },
      listUsageEventsByTeam: base.listUsageEventsByTeam.bind(base),
      findPassById: base.findPassById.bind(base),
      findPassByIdempotencyKey: base.findPassByIdempotencyKey.bind(base),
      findUsageEventByIdempotencyKey:
        base.findUsageEventByIdempotencyKey.bind(base),
      createPassWithEvent: base.createPassWithEvent.bind(base),
      createUsageEvent: base.createUsageEvent.bind(base),
      updatePassOptimistic: base.updatePassOptimistic.bind(base),
      deletePassCascade: base.deletePassCascade.bind(base),
    };

    const service = new DealPassMeteringService(failingRepo, {
      signingSecret: TEST_SECRET,
      circuitBreakerThreshold: 5,
      circuitBreakerWindowMs: 30_000,
      circuitBreakerCooldownMs: 30_000,
      rateLimitMaxTokens: 100,
    });

    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() => service.getStatus(TEAM_A));
    }

    await assert.rejects(
      () => service.getStatus(TEAM_A),
      (err: unknown) =>
        err instanceof DealPassError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN",
    );
  });

  it("enforces cross-tenant isolation and cascading delete preventing resurrection", async () => {
    const repo = new InMemoryDealPassRepository();
    const service = new DealPassMeteringService(repo, {
      signingSecret: TEST_SECRET,
    });

    const created = await service.createPass(TEAM_A, "user_1", {
      dealId: "deal_cascade_1",
      idempotencyKey: "idem_cascade_create",
    });

    // Cross-tenant delete rejected with 404
    const crossDelete = await handleDelete(
      new Request(
        `https://example.com/api/v2/docusend_papermaker/deal-pass-metering?teamId=${TEAM_B}&passId=${created.pass.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps: makeAuthDeps({ teamId: TEAM_B }) },
    );
    assert.equal(crossDelete.status, 404);

    // Same-tenant cascading delete succeeds
    const delRes = await handleDelete(
      new Request(
        `https://example.com/api/v2/docusend_papermaker/deal-pass-metering?teamId=${TEAM_A}&passId=${created.pass.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps: makeAuthDeps({ teamId: TEAM_A }) },
    );
    assert.equal(delRes.status, 200);

    // Verify pass and linked usage events are gone (no resurrection)
    const status = await service.getStatus(TEAM_A);
    assert.equal(status.passes.length, 0);
    assert.equal(status.usageEvents.length, 0);

    await assert.rejects(
      () =>
        service.updatePass(TEAM_A, "user_1", {
          action: "CANCEL",
          passId: created.pass.id,
          version: 1,
          idempotencyKey: "idem_resurrect",
        }),
      (err: unknown) => err instanceof DealPassError && err.httpStatus === 404,
    );
  });
});
