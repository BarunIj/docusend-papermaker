import assert from "node:assert/strict";
import { describe, it, beforeEach, afterEach } from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  DealSignalBusService,
  InMemoryDealSignalBusRepository,
  PrismaDealSignalBusRepository,
  signWebhookPayload,
  validateWebhookTargetUrl,
  verifyWebhookSignature,
} from "@/lib/deal-signal-bus";
import {
  handleDeleteDealSignalBus,
  handleGetDealSignalBus,
  handlePatchDealSignalBus,
  handlePostDealSignalBus,
} from "@/app/api/v2/docusend_papermaker/deal-signal-bus/handlers";

const TEST_SECRET = "test-deal-signal-bus-secret-32chars!";
const TEAM_A = "team_alpha";
const TEAM_B = "team_beta";

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): Partial<AuthDependencies> {
  return {
    getSessionUserId: async () => "user_admin_a",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (userId, teamId) => {
      if (userId === "user_admin_a" && teamId === TEAM_A) {
        return { role: "ADMIN", status: "ACTIVE", blockedAt: null };
      }
      if (userId === "user_member_a" && teamId === TEAM_A) {
        return { role: "MEMBER", status: "ACTIVE", blockedAt: null };
      }
      return null;
    },
    ...overrides,
  };
}

describe("R35-F77 Webhook & R03 Workflow Bus for Deal Signals", () => {
  const originalSecret = process.env.DEAL_SIGNAL_BUS_SECRET;
  const originalDocusend = process.env.DOCUSEND_SIGNING_SECRET;
  const originalNextAuth = process.env.NEXTAUTH_SECRET;

  beforeEach(() => {
    process.env.DEAL_SIGNAL_BUS_SECRET = TEST_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
  });

  afterEach(() => {
    if (originalSecret !== undefined) {
      process.env.DEAL_SIGNAL_BUS_SECRET = originalSecret;
    } else {
      delete process.env.DEAL_SIGNAL_BUS_SECRET;
    }
    if (originalDocusend !== undefined) {
      process.env.DOCUSEND_SIGNING_SECRET = originalDocusend;
    } else {
      delete process.env.DOCUSEND_SIGNING_SECRET;
    }
    if (originalNextAuth !== undefined) {
      process.env.NEXTAUTH_SECRET = originalNextAuth;
    } else {
      delete process.env.NEXTAUTH_SECRET;
    }
  });

  it("exposes live PrismaDealSignalBusRepository methods", () => {
    const repo = new PrismaDealSignalBusRepository();
    assert.equal(typeof repo.listSubscriptions, "function");
    assert.equal(typeof repo.createSubscription, "function");
    assert.equal(typeof repo.updateSubscriptionOptimistic, "function");
    assert.equal(typeof repo.deleteSubscriptionCascade, "function");
    assert.equal(typeof repo.createUsageEvent, "function");
  });

  it("signs and verifies webhook payloads with HMAC-SHA256", () => {
    const envelope = signWebhookPayload({
      targetUrl: "https://hooks.example.com/r03",
      workflowBusTarget: "R03_N8N",
      payload: { signalId: "sig-1", dwellSeconds: 200 },
      secret: TEST_SECRET,
    });
    assert.equal(
      verifyWebhookSignature({
        timestamp: envelope.timestamp,
        payload: envelope.payload,
        signatureHex: envelope.signatureHex,
        secret: TEST_SECRET,
      }),
      true,
    );
    assert.equal(
      verifyWebhookSignature({
        timestamp: envelope.timestamp,
        payload: { signalId: "sig-tampered", dwellSeconds: 200 },
        signatureHex: envelope.signatureHex,
        secret: TEST_SECRET,
      }),
      false,
    );
  });

  it("rejects non-HTTPS and private/localhost SSRF URLs with 400", () => {
    assert.equal(
      validateWebhookTargetUrl("https://hooks.example.com/webhook"),
      "https://hooks.example.com/webhook",
    );
    for (const bad of [
      "http://hooks.example.com/webhook",
      "https://localhost/hook",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/internal",
      "https://192.168.1.10/hook",
    ]) {
      assert.throws(() => validateWebhookTargetUrl(bad), {
        name: "DealSignalBusError",
      });
    }
  });

  it("enforces fail-closed 401/403 authentication and RBAC", async () => {
    const service = new DealSignalBusService({
      repository: new InMemoryDealSignalBusRepository(),
    });

    // 401 unauthenticated
    const unauthRes = await handleGetDealSignalBus(
      new Request(`https://app.test/api?teamId=${TEAM_A}`),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauthRes.status, 401);

    // 403 cross-tenant membership denied
    const crossRes = await handleGetDealSignalBus(
      new Request(`https://app.test/api?teamId=${TEAM_B}`),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(crossRes.status, 403);

    // 403 MEMBER cannot create subscription
    const memberPost = await handlePostDealSignalBus(
      new Request("https://app.test/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_A,
          targetUrl: "https://hooks.example.com/r03",
        }),
      }),
      {
        service,
        authDeps: makeAuthDeps({
          getSessionUserId: async () => "user_member_a",
        }),
      },
    );
    assert.equal(memberPost.status, 403);
  });

  it("handles POST validation (400), SSRF (400), idempotency, CloudEvents, and SSE", async () => {
    const service = new DealSignalBusService({
      repository: new InMemoryDealSignalBusRepository(),
    });

    const badZod = await handlePostDealSignalBus(
      new Request("https://app.test/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ teamId: "" }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(badZod.status, 400);

    const badSsrf = await handlePostDealSignalBus(
      new Request("https://app.test/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_A,
          targetUrl: "http://127.0.0.1:8080/hook",
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(badSsrf.status, 400);

    const created1 = await handlePostDealSignalBus(
      new Request("https://app.test/api", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "idem-1",
        },
        body: JSON.stringify({
          teamId: TEAM_A,
          targetUrl: "https://hooks.example.com/r03",
          minDwellSeconds: 120,
          maxRetries: 2,
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(created1.status, 201);
    const body1 = (await created1.json()) as {
      subscription: { id: string; version: number };
      deduplicated: boolean;
    };
    assert.equal(body1.deduplicated, false);

    // Idempotent replay
    const created2 = await handlePostDealSignalBus(
      new Request("https://app.test/api", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "idem-1",
        },
        body: JSON.stringify({
          teamId: TEAM_A,
          targetUrl: "https://hooks.example.com/r03",
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(created2.status, 200);
    const body2 = (await created2.json()) as {
      subscription: { id: string };
      deduplicated: boolean;
    };
    assert.equal(body2.deduplicated, true);
    assert.equal(body2.subscription.id, body1.subscription.id);

    // SSE stream
    const sseRes = await handleGetDealSignalBus(
      new Request(`https://app.test/api?teamId=${TEAM_A}&format=sse`),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(sseRes.status, 200);
    assert.match(
      sseRes.headers.get("content-type") ?? "",
      /text\/event-stream/,
    );
    assert.equal(sseRes.headers.get("cache-control"), "no-store");
    const sseText = await sseRes.text();
    assert.match(sseText, /event: cloudevent/);
  });

  it("applies R38 noise filtering, retry backoff, DLQ on maxRetries, 409 optimistic lock, and cascading delete", async () => {
    const repo = new InMemoryDealSignalBusRepository();
    const service = new DealSignalBusService({ repository: repo });

    const { subscription } = await service.createSubscription({
      teamId: TEAM_A,
      actorId: "user_admin_a",
      targetUrl: "https://hooks.example.com/r03",
      minDwellSeconds: 120,
      maxRetries: 2,
    });

    // R38 noise filter: dwellSeconds < minDwellSeconds
    const noiseRes = await service.dispatchSignal({
      teamId: TEAM_A,
      actorId: "user_admin_a",
      id: subscription.id,
      version: subscription.version,
      signal: {
        signalId: "sig-short",
        eventType: "doc.view",
        dwellSeconds: 45,
      },
    });
    assert.equal(noiseRes.outcome, "FILTERED_NOISE");
    assert.equal(noiseRes.subscription.status, "FILTERED_NOISE");
    assert.equal(noiseRes.signedEnvelope, null);

    // 409 optimistic lock with stale version
    const staleRes = await handlePatchDealSignalBus(
      new Request("https://app.test/api", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_A,
          id: subscription.id,
          version: subscription.version, // stale!
          status: "PAUSED",
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(staleRes.status, 409);

    // Retry 1 -> RETRY_SCHEDULED with backoff
    const fail1 = await service.dispatchSignal({
      teamId: TEAM_A,
      actorId: "user_admin_a",
      id: subscription.id,
      version: noiseRes.subscription.version,
      signal: {
        signalId: "sig-fail",
        eventType: "doc.view",
        dwellSeconds: 180,
      },
      simulateFailure: true,
      failureReason: "TIMEOUT",
    });
    assert.equal(fail1.outcome, "RETRY_SCHEDULED");
    assert.equal(fail1.subscription.retryCount, 1);
    assert.equal(fail1.backoffMs, 1000);

    // Retry 2 >= maxRetries -> DEAD_LETTERED
    const fail2 = await service.dispatchSignal({
      teamId: TEAM_A,
      actorId: "user_admin_a",
      id: subscription.id,
      version: fail1.subscription.version,
      signal: {
        signalId: "sig-fail",
        eventType: "doc.view",
        dwellSeconds: 180,
      },
      simulateFailure: true,
      failureReason: "TIMEOUT",
    });
    assert.equal(fail2.outcome, "DEAD_LETTERED");
    assert.equal(fail2.subscription.status, "DEAD_LETTERED");
    assert.equal(fail2.subscription.deadLetterCount, 1);
    assert.equal(fail2.subscription.deadLetterQueueJson.length, 1);

    // Cascading delete removes subscription and usage events
    const delRes = await handleDeleteDealSignalBus(
      new Request("https://app.test/api", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_A,
          id: subscription.id,
          version: fail2.subscription.version,
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(delRes.status, 200);
    const remainingSubs = await repo.listSubscriptions(TEAM_A);
    const remainingEvents = await repo.listUsageEvents(TEAM_A);
    assert.equal(remainingSubs.length, 0);
    assert.equal(remainingEvents.length, 0);
  });

  it("enforces 429 rate limit, 503 circuit breaker, and 500 fail-closed EnvConfigError", async () => {
    // 429 rate limit
    const rateLimiter = new TenantTokenBucketRateLimiter(1, 0);
    const rlService = new DealSignalBusService({
      repository: new InMemoryDealSignalBusRepository(),
      rateLimiter,
    });
    const ok = await handleGetDealSignalBus(
      new Request(`https://app.test/api?teamId=${TEAM_A}`),
      { service: rlService, authDeps: makeAuthDeps() },
    );
    assert.equal(ok.status, 200);
    const throttled = await handleGetDealSignalBus(
      new Request(`https://app.test/api?teamId=${TEAM_A}`),
      { service: rlService, authDeps: makeAuthDeps() },
    );
    assert.equal(throttled.status, 429);

    // 503 circuit breaker after 5 failures / 30s
    const cb = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const cbService = new DealSignalBusService({
      repository: new InMemoryDealSignalBusRepository(),
      circuitBreaker: cb,
    });
    for (let i = 0; i < 5; i += 1) {
      cbService.recordTenantFailure(TEAM_A);
    }
    assert.equal(cbService.isTenantDegraded(TEAM_A), true);
    const cbRes = await handlePostDealSignalBus(
      new Request("https://app.test/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_A,
          targetUrl: "https://hooks.example.com/r03",
        }),
      }),
      { service: cbService, authDeps: makeAuthDeps() },
    );
    assert.equal(cbRes.status, 503);

    // 500 fail-closed EnvConfigError when secret is missing
    delete process.env.DEAL_SIGNAL_BUS_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    const envService = new DealSignalBusService({
      repository: new InMemoryDealSignalBusRepository(),
    });
    const envRes = await handlePostDealSignalBus(
      new Request("https://app.test/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: TEAM_A,
          targetUrl: "https://hooks.example.com/r03",
        }),
      }),
      { service: envService, authDeps: makeAuthDeps() },
    );
    assert.equal(envRes.status, 500);
    const envBody = (await envRes.json()) as { error: string };
    assert.equal(envBody.error, new EnvConfigError("x").code);
  });
});
