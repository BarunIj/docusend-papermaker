import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";

import { EnvConfigError } from "@/lib/api/v2/docusend-env";

import { handleBillingWebhook } from "../../../app/api/v2/billing/webhooks/[provider]/handlers";
import { POST as postBillingWebhook } from "../../../app/api/v2/billing/webhooks/[provider]/route";
import { handleGetBillingUsage } from "../../../app/api/v2/teams/[teamId]/billing/usage/handlers";
import { handleCreateFirstLink } from "../../../app/api/v2/teams/[teamId]/onboarding/first-link/handlers";
import { computeHmacSha256Hex } from "../billing-webhooks";
import {
  computeUsageLedgerHash,
  signUsageInvoiceDigest,
  verifyUsageInvoiceDigest,
} from "../crypto";
import { MAX_FIRST_LINK_FILE_SIZE_BYTES, PLAN_LIMITS } from "../plan-limits";
import {
  ApplyWebhookUpdateParams,
  ApplyWebhookUpdateResult,
  RecordUsageParams,
  RecordUsageResult,
  UsageMeteringRepository,
} from "../prisma-repository";
import { UsageMeteringService } from "../service";
import {
  BillingWebhookReceiptRecord,
  TeamPlanQuotaRecord,
  UsageMeterEventRecord,
  UsageMeteringError,
} from "../types";

class InMemoryUsageMeteringRepository implements UsageMeteringRepository {
  public readonly quotas = new Map<string, TeamPlanQuotaRecord>();
  public readonly events = new Map<string, UsageMeterEventRecord>();
  public readonly receipts = new Map<string, BillingWebhookReceiptRecord>();
  private seq = 1;

  private nextId(prefix: string): string {
    const id = `${prefix}_${this.seq}`;
    this.seq += 1;
    return id;
  }

  async getOrCreateTeamQuota(teamId: string): Promise<TeamPlanQuotaRecord> {
    const existing = this.quotas.get(teamId);
    if (existing) {
      return { ...existing };
    }
    const now = new Date();
    const created: TeamPlanQuotaRecord = {
      id: this.nextId("quota"),
      teamId,
      planTier: "FREE",
      billingProvider: null,
      externalSubId: null,
      linksUsed: 0,
      documentsUsed: 0,
      dataroomsUsed: 0,
      aiCreditsUsed: 0,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.quotas.set(teamId, created);
    return { ...created };
  }

  async recordUsageAndIncrement(
    params: RecordUsageParams,
  ): Promise<RecordUsageResult> {
    const quota = await this.getOrCreateTeamQuota(params.teamId);
    const stored = this.quotas.get(params.teamId)!;
    const resultEvents: UsageMeterEventRecord[] = [];
    let allDeduplicated = true;

    for (const inc of params.increments) {
      const existing = this.events.get(inc.idempotencyKey);
      if (existing) {
        resultEvents.push({ ...existing });
        continue;
      }

      allDeduplicated = false;
      const evt: UsageMeterEventRecord = {
        id: this.nextId("evt"),
        teamId: params.teamId,
        metric: inc.metric,
        delta: inc.delta,
        idempotencyKey: inc.idempotencyKey,
        actorUserId: params.actorUserId ?? null,
        createdAt: new Date(),
      };
      this.events.set(inc.idempotencyKey, evt);
      resultEvents.push({ ...evt });

      if (inc.metric === "links") {
        stored.linksUsed += inc.delta;
      } else if (inc.metric === "documents") {
        stored.documentsUsed += inc.delta;
      } else if (inc.metric === "datarooms") {
        stored.dataroomsUsed += inc.delta;
      } else if (inc.metric === "aiCredits") {
        stored.aiCreditsUsed += inc.delta;
      }
    }

    if (!allDeduplicated) {
      stored.version += 1;
      stored.updatedAt = new Date();
    }

    return {
      quota: { ...(allDeduplicated ? quota : stored) },
      events: resultEvents,
      linkId:
        "lnk_" + resultEvents.find((event) => event.metric === "links")!.id,
      deduplicated: allDeduplicated,
    };
  }

  async findWebhookReceipt(
    externalEventId: string,
  ): Promise<BillingWebhookReceiptRecord | null> {
    const existing = this.receipts.get(externalEventId);
    return existing ? { ...existing } : null;
  }

  async applyBillingWebhookUpdate(
    params: ApplyWebhookUpdateParams,
  ): Promise<ApplyWebhookUpdateResult> {
    await this.getOrCreateTeamQuota(params.teamId);
    const storedQuota = this.quotas.get(params.teamId)!;
    const existingReceipt = this.receipts.get(params.externalEventId);

    if (existingReceipt) {
      return {
        receipt: { ...existingReceipt },
        quota: { ...storedQuota },
        deduplicated: true,
      };
    }

    const receipt: BillingWebhookReceiptRecord = {
      id: this.nextId("rcpt"),
      provider: params.provider,
      externalEventId: params.externalEventId,
      teamId: params.teamId,
      eventType: params.eventType,
      planTierApplied: params.planTierApplied,
      processedAt: new Date(),
    };
    this.receipts.set(params.externalEventId, receipt);

    if (params.planTierApplied) {
      storedQuota.planTier = params.planTierApplied;
    }
    storedQuota.billingProvider = params.provider;
    if (params.externalSubId) {
      storedQuota.externalSubId = params.externalSubId;
    }
    storedQuota.version += 1;
    storedQuota.updatedAt = new Date();

    return {
      receipt: { ...receipt },
      quota: { ...storedQuota },
      deduplicated: false,
    };
  }
}

class MockAuthError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

function createStrictMockAuth(
  sessions: Record<string, { userId: string; teamId: string; role: string }>,
) {
  return async (args: {
    request: Request;
    teamId: string;
    allowedRoles?: readonly string[];
    deps?: unknown;
  }) => {
    const authHeader = args.request.headers.get("authorization");
    const hasSpoofHeaders =
      args.request.headers.has("x-tenant-id") ||
      args.request.headers.has("x-actor-roles") ||
      args.request.headers.has("x-actor-permissions") ||
      args.request.headers.has("x-actor-id");

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      if (hasSpoofHeaders) {
        throw new MockAuthError(
          403,
          "FORBIDDEN_SPOOFED_HEADERS",
          "Untrusted actor or tenant headers are rejected.",
        );
      }
      throw new MockAuthError(401, "UNAUTHORIZED", "Authentication required.");
    }

    const token = authHeader.slice("Bearer ".length).trim();
    const session = sessions[token];
    if (!session) {
      throw new MockAuthError(401, "UNAUTHORIZED", "Invalid session token.");
    }

    if (hasSpoofHeaders) {
      throw new MockAuthError(
        403,
        "FORBIDDEN_SPOOFED_HEADERS",
        "Untrusted actor or tenant headers are rejected.",
      );
    }

    if (session.teamId !== args.teamId) {
      throw new MockAuthError(
        403,
        "CROSS_TENANT_FORBIDDEN",
        "Cross-tenant team access is forbidden.",
      );
    }

    return session;
  };
}

describe("UsageMetering crypto helpers", () => {
  it("computes deterministic SHA-256 ledger hash chains and changes on tamper", () => {
    const entry1 = {
      teamId: "team_alpha",
      metric: "links",
      delta: 1,
      idempotencyKey: "idem_1",
      recordedAtIso: "2026-12-19T00:00:00.000Z",
    };
    const hash1 = computeUsageLedgerHash("GENESIS", entry1);
    const hash1Repeat = computeUsageLedgerHash("GENESIS", entry1);
    assert.equal(hash1, hash1Repeat);
    assert.equal(hash1.length, 64);

    const hashTampered = computeUsageLedgerHash("GENESIS", {
      ...entry1,
      delta: 2,
    });
    assert.notEqual(hash1, hashTampered);

    const hash2 = computeUsageLedgerHash(hash1, {
      ...entry1,
      idempotencyKey: "idem_2",
    });
    assert.notEqual(hash2, hash1);
  });

  it("signs and verifies invoice digests with canonical JSON and rejects tampering", () => {
    const secret = "usage-metering-invoice-secret-123456";
    const sigA = signUsageInvoiceDigest(
      { totalCents: 4900, teamId: "team_alpha", currency: "USD" },
      secret,
    );
    const sigB = signUsageInvoiceDigest(
      { currency: "USD", teamId: "team_alpha", totalCents: 4900 },
      secret,
    );
    assert.equal(sigA, sigB);
    assert.equal(
      verifyUsageInvoiceDigest(
        { currency: "USD", totalCents: 4900, teamId: "team_alpha" },
        sigA,
        secret,
      ),
      true,
    );
    assert.equal(
      verifyUsageInvoiceDigest(
        { currency: "USD", totalCents: 5000, teamId: "team_alpha" },
        sigA,
        secret,
      ),
      false,
    );
    assert.equal(
      verifyUsageInvoiceDigest(
        { currency: "USD", totalCents: 4900, teamId: "team_alpha" },
        `${sigA.slice(0, -1)}${sigA.endsWith("0") ? "1" : "0"}`,
        secret,
      ),
      false,
    );
  });

  it("fails closed with EnvConfigError when signing secret env vars are missing", () => {
    const prevUsage = process.env.USAGE_METERING_SIGNING_SECRET;
    const prevInvoice = process.env.BILLING_INVOICE_SIGNING_SECRET;
    delete process.env.USAGE_METERING_SIGNING_SECRET;
    delete process.env.BILLING_INVOICE_SIGNING_SECRET;
    try {
      assert.throws(
        () =>
          signUsageInvoiceDigest({ teamId: "team_alpha", totalCents: 1000 }),
        (err: unknown) => err instanceof EnvConfigError,
      );
      assert.throws(
        () =>
          verifyUsageInvoiceDigest(
            { teamId: "team_alpha", totalCents: 1000 },
            "00".repeat(32),
          ),
        (err: unknown) => err instanceof EnvConfigError,
      );
    } finally {
      if (prevUsage !== undefined) {
        process.env.USAGE_METERING_SIGNING_SECRET = prevUsage;
      }
      if (prevInvoice !== undefined) {
        process.env.BILLING_INVOICE_SIGNING_SECRET = prevInvoice;
      }
    }
  });
});

describe("UsageMeteringService - First-Link Onboarding & Hard Quota Enforcement", () => {
  it("completes 30-second first-link creation and records immutable usage ledger events", async () => {
    const repo = new InMemoryUsageMeteringRepository();
    const service = new UsageMeteringService(repo);

    const result = await service.createFirstLinkOnboarding(
      "team_alpha",
      "user_1",
      {
        documentTitle: "Series A Pitch Deck",
        fileName: "pitch-deck.pdf",
        fileSizeBytes: 2 * 1024 * 1024,
      },
    );

    assert.equal(result.teamId, "team_alpha");
    assert.ok(result.linkSlug.startsWith("lnk_"));
    assert.equal(result.shareUrl, `/view/${result.linkSlug}`);
    assert.equal(result.quota.linksUsed, 1);
    assert.equal(result.quota.documentsUsed, 1);
    assert.equal(result.events.length, 2);
    assert.equal(result.timing.targetMs, 30_000);
    assert.equal(result.timing.withinTarget, true);

    const ledgerEvents = Array.from(repo.events.values());
    assert.equal(ledgerEvents.length, 2);
    assert.deepEqual(ledgerEvents.map((e) => e.metric).sort(), [
      "documents",
      "links",
    ]);
    assert.equal(ledgerEvents[0].actorUserId, "user_1");
  });

  it("rejects files larger than 50MB", async () => {
    const repo = new InMemoryUsageMeteringRepository();
    const service = new UsageMeteringService(repo);

    await assert.rejects(
      () =>
        service.createFirstLinkOnboarding("team_alpha", "user_1", {
          documentTitle: "Huge Deck",
          fileSizeBytes: MAX_FIRST_LINK_FILE_SIZE_BYTES + 1,
        }),
      (err: unknown) => {
        assert.ok(err instanceof UsageMeteringError);
        assert.equal(err.httpStatus, 400);
        assert.equal(err.code, "FILE_TOO_LARGE");
        return true;
      },
    );
  });

  it("enforces hard FREE plan limits and returns 402 PLAN_LIMIT_EXCEEDED on the 4th link", async () => {
    const repo = new InMemoryUsageMeteringRepository();
    const service = new UsageMeteringService(repo);

    for (let i = 1; i <= PLAN_LIMITS.FREE.links; i += 1) {
      const created = await service.createFirstLinkOnboarding(
        "team_free",
        "user_free",
        {
          documentTitle: `Doc ${i}`,
          fileSizeBytes: 1024,
        },
      );
      assert.equal(created.quota.linksUsed, i);
      assert.equal(created.quota.documentsUsed, i);
    }

    const summaryBeforeBlock = await service.getUsageSummary("team_free");
    assert.equal(summaryBeforeBlock.planTier, "FREE");
    assert.equal(summaryBeforeBlock.upgradeNeeded, true);
    assert.equal(summaryBeforeBlock.usage.links, 3);
    assert.equal(summaryBeforeBlock.limits.links, 3);

    await assert.rejects(
      () =>
        service.createFirstLinkOnboarding("team_free", "user_free", {
          documentTitle: "Doc 4 Over Limit",
          fileSizeBytes: 1024,
        }),
      (err: unknown) => {
        assert.ok(err instanceof UsageMeteringError);
        assert.equal(err.httpStatus, 402);
        assert.equal(err.code, "PLAN_LIMIT_EXCEEDED");
        return true;
      },
    );
  });
});

describe("UsageMeteringService - Billing Webhooks (Razorpay, Lemon Squeezy, Paddle)", () => {
  it("verifies Razorpay HMAC-SHA256, upgrades tier to PRO, and deduplicates replayed events", async () => {
    const repo = new InMemoryUsageMeteringRepository();
    const service = new UsageMeteringService(repo);
    const secret = "rzp_test_secret_123";

    const rawBody = JSON.stringify({
      event_id: "evt_rzp_001",
      event: "subscription.activated",
      payload: {
        subscription: {
          entity: {
            id: "sub_rzp_99",
            notes: {
              teamId: "team_india",
              planTier: "PRO",
            },
          },
        },
      },
    });
    const sig = computeHmacSha256Hex(secret, rawBody);

    const first = await service.processBillingWebhook(
      "RAZORPAY",
      rawBody,
      { "x-razorpay-signature": sig },
      secret,
    );
    assert.equal(first.status, "processed");
    assert.equal(first.deduplicated, false);
    assert.equal(first.planTierApplied, "PRO");
    assert.equal(first.quota?.planTier, "PRO");
    assert.equal(first.quota?.billingProvider, "RAZORPAY");
    const versionAfterFirst = first.quota?.version;

    // Replay same event_id -> idempotent no-op
    const replay = await service.processBillingWebhook(
      "RAZORPAY",
      rawBody,
      { "x-razorpay-signature": sig },
      secret,
    );
    assert.equal(replay.status, "duplicate");
    assert.equal(replay.deduplicated, true);

    const summary = await service.getUsageSummary("team_india");
    assert.equal(summary.planTier, "PRO");
    assert.equal(summary.version, versionAfterFirst);
  });

  it("verifies Lemon Squeezy HMAC-SHA256 and upgrades tier to AGENCY", async () => {
    const repo = new InMemoryUsageMeteringRepository();
    const service = new UsageMeteringService(repo);
    const secret = "ls_webhook_secret_456";

    const rawBody = JSON.stringify({
      meta: {
        webhook_id: "evt_ls_001",
        event_name: "subscription_created",
        custom_data: {
          teamId: "team_global",
          planTier: "AGENCY",
        },
      },
      data: {
        id: "sub_ls_77",
        attributes: {
          variant_name: "Agency Annual",
        },
      },
    });
    const sig = computeHmacSha256Hex(secret, rawBody);

    const result = await service.processBillingWebhook(
      "LEMON_SQUEEZY",
      rawBody,
      { "x-signature": sig },
      secret,
    );
    assert.equal(result.status, "processed");
    assert.equal(result.planTierApplied, "AGENCY");
    assert.equal(result.quota?.planTier, "AGENCY");
    assert.equal(result.quota?.billingProvider, "LEMON_SQUEEZY");

    // AGENCY has unlimited (-1) links & docs
    const summary = await service.getUsageSummary("team_global");
    assert.equal(summary.limits.links, -1);
    assert.equal(summary.limits.documents, -1);
  });

  it("verifies Paddle timestamped HMAC-SHA256 (ts=...;h1=...) and handles downgrade on cancellation", async () => {
    const repo = new InMemoryUsageMeteringRepository();
    const fixedNow = new Date("2026-12-18T12:00:00.000Z");
    const service = new UsageMeteringService(repo, { now: () => fixedNow });
    const secret = "pdl_webhook_secret_789";
    const ts = Math.floor(fixedNow.getTime() / 1000);

    const upgradeBody = JSON.stringify({
      event_id: "evt_pdl_001",
      event_type: "subscription.activated",
      data: {
        id: "sub_pdl_55",
        custom_data: {
          teamId: "team_eu",
          planTier: "PRO",
        },
      },
    });
    const upgradeSig = computeHmacSha256Hex(secret, `${ts}:${upgradeBody}`);

    const upgraded = await service.processBillingWebhook(
      "PADDLE",
      upgradeBody,
      { "paddle-signature": `ts=${ts};h1=${upgradeSig}` },
      secret,
    );
    assert.equal(upgraded.quota?.planTier, "PRO");

    const cancelBody = JSON.stringify({
      event_id: "evt_pdl_002",
      event_type: "subscription.canceled",
      data: {
        id: "sub_pdl_55",
        custom_data: {
          teamId: "team_eu",
        },
      },
    });
    const cancelSig = computeHmacSha256Hex(secret, `${ts}:${cancelBody}`);

    const downgraded = await service.processBillingWebhook(
      "PADDLE",
      cancelBody,
      { "paddle-signature": `ts=${ts};h1=${cancelSig}` },
      secret,
    );
    assert.equal(downgraded.planTierApplied, "FREE");
    assert.equal(downgraded.quota?.planTier, "FREE");
  });

  it("rejects invalid signatures and missing secrets with 401 across all providers", async () => {
    const repo = new InMemoryUsageMeteringRepository();
    const service = new UsageMeteringService(repo);
    const body = JSON.stringify({ event_id: "evt_bad", teamId: "team_x" });
    const badHex = crypto.randomBytes(32).toString("hex");

    await assert.rejects(
      () =>
        service.processBillingWebhook(
          "RAZORPAY",
          body,
          { "x-razorpay-signature": badHex },
          "rzp_secret",
        ),
      (err: unknown) =>
        err instanceof UsageMeteringError && err.httpStatus === 401,
    );

    await assert.rejects(
      () =>
        service.processBillingWebhook(
          "LEMON_SQUEEZY",
          body,
          { "x-signature": badHex },
          "ls_secret",
        ),
      (err: unknown) =>
        err instanceof UsageMeteringError && err.httpStatus === 401,
    );

    const ts = Math.floor(Date.now() / 1000);
    await assert.rejects(
      () =>
        service.processBillingWebhook(
          "PADDLE",
          body,
          { "paddle-signature": `ts=${ts};h1=${badHex}` },
          "pdl_secret",
        ),
      (err: unknown) =>
        err instanceof UsageMeteringError && err.httpStatus === 401,
    );

    // Fail closed when secret is missing
    await assert.rejects(
      () =>
        service.processBillingWebhook(
          "RAZORPAY",
          body,
          { "x-razorpay-signature": badHex },
          "",
        ),
      (err: unknown) =>
        err instanceof UsageMeteringError &&
        err.httpStatus === 401 &&
        err.code === "WEBHOOK_SECRET_MISSING",
    );
  });
});

describe("API Route Handlers - Auth Isolation, Spoofed Headers & Webhook Endpoint", () => {
  const sessions = {
    valid_team_a_token: { userId: "user_a", teamId: "team_a", role: "ADMIN" },
    valid_team_b_token: { userId: "user_b", teamId: "team_b", role: "MEMBER" },
  };

  it("enforces 401 anonymous, 403 spoofed headers, 403 cross-tenant, and 201 authorized on first-link POST", async () => {
    const repo = new InMemoryUsageMeteringRepository();
    const service = new UsageMeteringService(repo);
    const mockAuth = createStrictMockAuth(sessions);
    const payload = JSON.stringify({
      documentTitle: "Onboarding Deck",
      fileSizeBytes: 4096,
    });

    // 401 anonymous
    const anonRes = await handleCreateFirstLink(
      new Request(
        "https://app.test/api/v2/teams/team_a/onboarding/first-link",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: payload,
        },
      ),
      "team_a",
      { requireAuth: mockAuth as never, service },
    );
    assert.equal(anonRes.status, 401);

    // 403 spoofed headers
    const spoofRes = await handleCreateFirstLink(
      new Request(
        "https://app.test/api/v2/teams/team_a/onboarding/first-link",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": "team_a",
            "x-actor-roles": "OWNER",
            "x-actor-permissions": "*",
            "x-actor-id": "user_a",
          },
          body: payload,
        },
      ),
      "team_a",
      { requireAuth: mockAuth as never, service },
    );
    assert.equal(spoofRes.status, 403);

    // 403 cross-tenant
    const crossTenantRes = await handleCreateFirstLink(
      new Request(
        "https://app.test/api/v2/teams/team_a/onboarding/first-link",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer valid_team_b_token",
          },
          body: payload,
        },
      ),
      "team_a",
      { requireAuth: mockAuth as never, service },
    );
    assert.equal(crossTenantRes.status, 403);

    const invalidBodies = [
      ["{", "INVALID_JSON_BODY"],
      ["null", "INVALID_REQUEST_BODY"],
      ["[]", "INVALID_REQUEST_BODY"],
      ["42", "INVALID_REQUEST_BODY"],
      [
        JSON.stringify({
          documentTitle: "Invalid size",
          fileSizeBytes: "4096",
        }),
        "INVALID_FILE_SIZE",
      ],
      [
        JSON.stringify({
          documentTitle: "Oversized deck",
          fileName: "deck.pdf",
          fileSizeBytes: MAX_FIRST_LINK_FILE_SIZE_BYTES + 1,
          idempotencyKey: "oversized-upload",
        }),
        "FILE_TOO_LARGE",
      ],
    ] as const;
    for (const [body, code] of invalidBodies) {
      const response = await handleCreateFirstLink(
        new Request(
          "https://app.test/api/v2/teams/team_a/onboarding/first-link",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: "Bearer valid_team_a_token",
            },
            body,
          },
        ),
        "team_a",
        { requireAuth: mockAuth as never, service },
      );
      assert.equal(response.status, 400, code);
      assert.equal((await response.json()).error.code, code);
    }

    // 201 authorized team member
    const okRes = await handleCreateFirstLink(
      new Request(
        "https://app.test/api/v2/teams/team_a/onboarding/first-link",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer valid_team_a_token",
          },
          body: payload,
        },
      ),
      "team_a",
      { requireAuth: mockAuth as never, service },
    );
    assert.equal(okRes.status, 201);
    const okBody = (await okRes.json()) as {
      linkSlug: string;
      quota: { linksUsed: number };
    };
    assert.ok(okBody.linkSlug.startsWith("lnk_"));
    assert.equal(okBody.quota.linksUsed, 1);
  });

  it("enforces 401 anonymous, 403 spoofed headers, 403 cross-tenant, and 200 authorized on billing usage GET", async () => {
    const repo = new InMemoryUsageMeteringRepository();
    const service = new UsageMeteringService(repo);
    const mockAuth = createStrictMockAuth(sessions);

    // 401 anonymous
    const anonRes = await handleGetBillingUsage(
      new Request("https://app.test/api/v2/teams/team_a/billing/usage"),
      "team_a",
      { requireAuth: mockAuth as never, service },
    );
    assert.equal(anonRes.status, 401);

    // 403 spoofed headers
    const spoofRes = await handleGetBillingUsage(
      new Request("https://app.test/api/v2/teams/team_a/billing/usage", {
        headers: {
          "x-tenant-id": "team_a",
          "x-actor-id": "user_a",
        },
      }),
      "team_a",
      { requireAuth: mockAuth as never, service },
    );
    assert.equal(spoofRes.status, 403);

    // 403 cross-tenant
    const crossRes = await handleGetBillingUsage(
      new Request("https://app.test/api/v2/teams/team_a/billing/usage", {
        headers: {
          authorization: "Bearer valid_team_b_token",
        },
      }),
      "team_a",
      { requireAuth: mockAuth as never, service },
    );
    assert.equal(crossRes.status, 403);

    // 200 authorized
    const okRes = await handleGetBillingUsage(
      new Request("https://app.test/api/v2/teams/team_a/billing/usage", {
        headers: {
          authorization: "Bearer valid_team_a_token",
        },
      }),
      "team_a",
      { requireAuth: mockAuth as never, service },
    );
    assert.equal(okRes.status, 200);
    const summary = (await okRes.json()) as {
      teamId: string;
      planTier: string;
    };
    assert.equal(summary.teamId, "team_a");
    assert.equal(summary.planTier, "FREE");
  });

  it("rejects an unsupported provider through the billing webhook route", async () => {
    const provider = "unsupported";
    const response = await postBillingWebhook(
      new Request("https://app.test/api/v2/billing/webhooks/unsupported", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      { params: Promise.resolve({ provider }) },
    );

    assert.equal(response.status, 400);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), {
      error: {
        code: "UNSUPPORTED_BILLING_PROVIDER",
        message: "Unsupported billing provider: unsupported",
      },
    });
  });

  it("handles public billing webhook POST with HMAC verification and 401 on tampered payload", async () => {
    const repo = new InMemoryUsageMeteringRepository();
    const service = new UsageMeteringService(repo);
    const secret = "webhook_handler_secret";

    const rawBody = JSON.stringify({
      event_id: "evt_http_001",
      event: "subscription.activated",
      payload: {
        subscription: {
          entity: {
            id: "sub_http_1",
            notes: { teamId: "team_a", planTier: "PRO" },
          },
        },
      },
    });
    const validSig = computeHmacSha256Hex(secret, rawBody);

    const badRes = await handleBillingWebhook(
      new Request("https://app.test/api/v2/billing/webhooks/razorpay", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-razorpay-signature": "deadbeef",
        },
        body: rawBody,
      }),
      "razorpay",
      { service, getWebhookSecret: () => secret },
    );
    assert.equal(badRes.status, 401);

    const okRes = await handleBillingWebhook(
      new Request("https://app.test/api/v2/billing/webhooks/razorpay", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-razorpay-signature": validSig,
        },
        body: rawBody,
      }),
      "razorpay",
      { service, getWebhookSecret: () => secret },
    );
    assert.equal(okRes.status, 200);
    const okData = (await okRes.json()) as {
      received: boolean;
      status: string;
      planTierApplied: string;
    };
    assert.equal(okData.received, true);
    assert.equal(okData.status, "processed");
    assert.equal(okData.planTierApplied, "PRO");
  });
});
