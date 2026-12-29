import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  handleDeleteCrmConnection,
  handleGetCrmConnections,
  handlePostCrmConnection,
} from "../../../app/api/v2/teams/[teamId]/crm-sync/connections/handlers";
import {
  handleGetCrmWebhooks,
  handlePostCrmWebhook,
} from "../../../app/api/v2/teams/[teamId]/crm-sync/webhooks/handlers";
import {
  decryptSecret,
  encryptSecret,
  signWebhookPayload,
  verifyWebhookSignature,
} from "../crypto";
import type {
  CreateDeliveryAttemptData,
  CreateWebhookEndpointData,
  CrmSyncRepository,
  UpsertCrmConnectionData,
} from "../prisma-repository";
import { CrmSyncService } from "../service";
import {
  type CrmConnectionRecord,
  type CrmDeliveryAttemptRecord,
  type CrmEventType,
  type CrmProvider,
  CrmSyncError,
  type CrmWebhookEndpointRecord,
  type WebhookHttpRequest,
} from "../types";

const TEST_MASTER_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

class InMemoryCrmSyncRepository implements CrmSyncRepository {
  public readonly connections = new Map<string, CrmConnectionRecord>();
  public readonly webhooks = new Map<string, CrmWebhookEndpointRecord>();
  public readonly deliveries = new Map<string, CrmDeliveryAttemptRecord>();
  private counter = 0;

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}_${this.counter}`;
  }

  private connKey(teamId: string, provider: CrmProvider): string {
    return `${teamId}::${provider}`;
  }

  async listConnections(teamId: string): Promise<CrmConnectionRecord[]> {
    return Array.from(this.connections.values()).filter(
      (c) => c.teamId === teamId,
    );
  }

  async findConnection(
    teamId: string,
    provider: CrmProvider,
  ): Promise<CrmConnectionRecord | null> {
    return this.connections.get(this.connKey(teamId, provider)) ?? null;
  }

  async upsertConnection(
    data: UpsertCrmConnectionData,
  ): Promise<CrmConnectionRecord> {
    const key = this.connKey(data.teamId, data.provider);
    const existing = this.connections.get(key);
    const now = new Date();
    const record: CrmConnectionRecord = existing
      ? {
          ...existing,
          encryptedAccessToken: data.encryptedAccessToken,
          encryptedRefreshToken: data.encryptedRefreshToken,
          scopes: data.scopes,
          status: data.status,
          fieldMappingJson: data.fieldMappingJson,
          version: existing.version + 1,
          updatedAt: now,
        }
      : {
          id: this.nextId("conn"),
          teamId: data.teamId,
          provider: data.provider,
          encryptedAccessToken: data.encryptedAccessToken,
          encryptedRefreshToken: data.encryptedRefreshToken,
          scopes: data.scopes,
          status: data.status,
          fieldMappingJson: data.fieldMappingJson,
          version: 1,
          createdAt: now,
          updatedAt: now,
        };

    this.connections.set(key, record);
    return record;
  }

  async revokeConnection(
    teamId: string,
    provider: CrmProvider,
  ): Promise<CrmConnectionRecord | null> {
    const key = this.connKey(teamId, provider);
    const existing = this.connections.get(key);
    if (!existing) {
      return null;
    }
    const updated: CrmConnectionRecord = {
      ...existing,
      status: "REVOKED",
      encryptedAccessToken: "",
      encryptedRefreshToken: null,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.connections.set(key, updated);
    return updated;
  }

  async listWebhookEndpoints(
    teamId: string,
  ): Promise<CrmWebhookEndpointRecord[]> {
    return Array.from(this.webhooks.values()).filter(
      (w) => w.teamId === teamId,
    );
  }

  async createWebhookEndpoint(
    data: CreateWebhookEndpointData,
  ): Promise<CrmWebhookEndpointRecord> {
    const now = new Date();
    const record: CrmWebhookEndpointRecord = {
      id: this.nextId("wh"),
      teamId: data.teamId,
      targetUrl: data.targetUrl,
      signingSecretEnc: data.signingSecretEnc,
      eventsJson: data.eventsJson,
      active: data.active,
      createdAt: now,
      updatedAt: now,
    };
    this.webhooks.set(record.id, record);
    return record;
  }

  async findDeliveryByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<CrmDeliveryAttemptRecord | null> {
    return this.deliveries.get(idempotencyKey) ?? null;
  }

  async createDeliveryAttempt(
    data: CreateDeliveryAttemptData,
  ): Promise<CrmDeliveryAttemptRecord> {
    const now = new Date();
    const record: CrmDeliveryAttemptRecord = {
      id: this.nextId("deliv"),
      teamId: data.teamId,
      endpointId: data.endpointId,
      eventType: data.eventType,
      idempotencyKey: data.idempotencyKey,
      payloadHash: data.payloadHash,
      status: data.status,
      httpStatus: data.httpStatus,
      attemptCount: data.attemptCount,
      lastError: data.lastError,
      createdAt: now,
      updatedAt: now,
    };
    this.deliveries.set(data.idempotencyKey, record);
    return record;
  }

  async listDeliveryAttempts(
    teamId: string,
    limit = 50,
  ): Promise<CrmDeliveryAttemptRecord[]> {
    return Array.from(this.deliveries.values())
      .filter((d) => d.teamId === teamId)
      .slice(0, limit);
  }
}

class MockAuthGuardError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.name = "AuthGuardError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

interface MockSession {
  userId: string;
  teamId: string;
  role: "ADMIN" | "MANAGER" | "MEMBER";
}

function createAuthStub(session: MockSession | null) {
  return async ({
    request,
    teamId,
    allowedRoles,
  }: {
    request: Request;
    teamId: string;
    allowedRoles?: string[];
    deps?: unknown;
  }) => {
    const hasSpoofedHeaders =
      request.headers.has("x-tenant-id") ||
      request.headers.has("x-actor-roles") ||
      request.headers.has("x-actor-permissions") ||
      request.headers.has("x-actor-id");

    if (!session) {
      if (hasSpoofedHeaders) {
        throw new MockAuthGuardError(
          403,
          "SPOOFED_AUTH_HEADERS",
          "Untrusted identity headers cannot authenticate requests.",
        );
      }
      throw new MockAuthGuardError(
        401,
        "UNAUTHENTICATED",
        "Authentication is required.",
      );
    }

    if (session.teamId !== teamId) {
      throw new MockAuthGuardError(
        403,
        "CROSS_TENANT_FORBIDDEN",
        "Actor does not belong to requested team.",
      );
    }

    if (allowedRoles && !allowedRoles.includes(session.role)) {
      throw new MockAuthGuardError(
        403,
        "INSUFFICIENT_ROLE",
        `Role ${session.role} is not permitted for this action.`,
      );
    }

    return {
      userId: session.userId,
      teamId: session.teamId,
      role: session.role,
    };
  };
}

describe("CRM Sync Crypto (AES-256-GCM & HMAC-SHA256)", () => {
  it("encrypts and decrypts secrets with random IV roundtrip", () => {
    const secret = "hs_pat_live_998877665544332211";
    const enc1 = encryptSecret(secret, TEST_MASTER_KEY);
    const enc2 = encryptSecret(secret, TEST_MASTER_KEY);

    assert.notEqual(enc1, secret);
    assert.notEqual(
      enc1,
      enc2,
      "Random 12-byte IV must produce unique ciphertexts",
    );
    assert.equal(decryptSecret(enc1, TEST_MASTER_KEY), secret);
    assert.equal(decryptSecret(enc2, TEST_MASTER_KEY), secret);
  });

  it("rejects tampered ciphertext, tampered authTag, and wrong key", () => {
    const enc = encryptSecret("pd_oauth_token_super_secret", TEST_MASTER_KEY);
    const parts = enc.split(":");
    assert.equal(parts.length, 4);

    // Tamper ciphertext bytes
    const payloadBuf = Buffer.from(parts[3], "base64");
    payloadBuf[0] = payloadBuf[0] ^ 0xff;
    const tamperedPayload = [
      parts[0],
      parts[1],
      parts[2],
      payloadBuf.toString("base64"),
    ].join(":");

    assert.throws(
      () => decryptSecret(tamperedPayload, TEST_MASTER_KEY),
      (err: unknown) =>
        err instanceof CrmSyncError && err.code === "DECRYPTION_FAILED",
    );

    // Tamper authTag
    const tagBuf = Buffer.from(parts[2], "base64");
    tagBuf[0] = tagBuf[0] ^ 0x01;
    const tamperedTag = [
      parts[0],
      parts[1],
      tagBuf.toString("base64"),
      parts[3],
    ].join(":");

    assert.throws(
      () => decryptSecret(tamperedTag, TEST_MASTER_KEY),
      (err: unknown) =>
        err instanceof CrmSyncError && err.code === "DECRYPTION_FAILED",
    );

    // Wrong key
    assert.throws(
      () =>
        decryptSecret(
          enc,
          "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
        ),
      (err: unknown) =>
        err instanceof CrmSyncError && err.code === "DECRYPTION_FAILED",
    );
  });

  it("signs webhook payloads with HMAC-SHA256 and rejects tampered payloads or signatures", () => {
    const payload = JSON.stringify({ eventType: "lead.hot", amount: 5000 });
    const signingSecret = "whsec_live_1234567890abcdef";
    const sig = signWebhookPayload(payload, signingSecret);

    assert.ok(sig.startsWith("sha256="));
    assert.equal(verifyWebhookSignature(payload, signingSecret, sig), true);

    // Tampered payload
    assert.equal(
      verifyWebhookSignature(
        JSON.stringify({ eventType: "lead.hot", amount: 9999 }),
        signingSecret,
        sig,
      ),
      false,
    );

    // Tampered signature
    const badSig = `${sig.slice(0, -1)}${sig.endsWith("a") ? "b" : "a"}`;
    assert.equal(verifyWebhookSignature(payload, signingSecret, badSig), false);

    // Wrong secret
    assert.equal(
      verifyWebhookSignature(payload, "whsec_wrong_secret_123456", sig),
      false,
    );
  });
});

describe("CrmSyncService (Connections, Webhooks, SSRF, Dispatch & Idempotency)", () => {
  it("connects and revokes HubSpot and Pipedrive with encrypted tokens", async () => {
    const repo = new InMemoryCrmSyncRepository();
    const service = new CrmSyncService({
      repository: repo,
      encryptionKey: TEST_MASTER_KEY,
    });

    const hs = await service.connectProvider("team_alpha", {
      provider: "HUBSPOT",
      accessToken: "hs_access_token_12345678",
      refreshToken: "hs_refresh_token_87654321",
      scopes: ["crm.objects.contacts.write", "crm.objects.deals.write"],
      fieldMapping: { email: "hs_lead_email" },
    });

    assert.equal(hs.provider, "HUBSPOT");
    assert.equal(hs.status, "ACTIVE");
    assert.equal(hs.hasRefreshToken, true);
    assert.deepEqual(hs.fieldMapping, { email: "hs_lead_email" });

    const storedHs = await repo.findConnection("team_alpha", "HUBSPOT");
    assert.ok(storedHs);
    assert.notEqual(storedHs.encryptedAccessToken, "hs_access_token_12345678");
    assert.equal(
      decryptSecret(storedHs.encryptedAccessToken, TEST_MASTER_KEY),
      "hs_access_token_12345678",
    );

    const pd = await service.connectProvider("team_alpha", {
      provider: "PIPEDRIVE",
      accessToken: "pd_access_token_abcdefgh",
      scopes: ["deals:full", "contacts:full"],
    });
    assert.equal(pd.provider, "PIPEDRIVE");
    assert.equal(pd.status, "ACTIVE");

    const revoked = await service.revokeConnection("team_alpha", "HUBSPOT");
    assert.equal(revoked.status, "REVOKED");
    assert.equal(revoked.hasRefreshToken, false);

    const storedAfterRevoke = await repo.findConnection(
      "team_alpha",
      "HUBSPOT",
    );
    assert.ok(storedAfterRevoke);
    assert.equal(storedAfterRevoke.encryptedAccessToken, "");
    assert.equal(storedAfterRevoke.encryptedRefreshToken, null);
  });

  it("rejects non-HTTPS and private/localhost SSRF webhook URLs", async () => {
    const repo = new InMemoryCrmSyncRepository();
    const service = new CrmSyncService({
      repository: repo,
      encryptionKey: TEST_MASTER_KEY,
    });

    const blockedUrls = [
      "http://hooks.zapier.com/hooks/catch/123/abc",
      "https://localhost/webhook",
      "https://127.0.0.1:8443/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://192.168.1.50/hook",
      "https://10.0.0.12/hook",
      "https://[::1]/hook",
    ];

    for (const url of blockedUrls) {
      await assert.rejects(
        () =>
          service.registerWebhookEndpoint("team_alpha", {
            targetUrl: url,
            signingSecret: "whsec_valid_secret_1234567890",
            events: ["document.viewed"],
          }),
        (err: unknown) => err instanceof CrmSyncError && err.httpStatus === 400,
      );
    }
  });

  it("dispatches all 4 event types with valid HMAC signatures, deduplicates repeats, and records transport failures", async () => {
    const repo = new InMemoryCrmSyncRepository();
    const sentRequests: WebhookHttpRequest[] = [];
    let shouldFailTransport = false;

    const service = new CrmSyncService({
      repository: repo,
      encryptionKey: TEST_MASTER_KEY,
      transport: async (req) => {
        sentRequests.push(req);
        if (shouldFailTransport) {
          throw new Error("ECONNREFUSED upstream webhook receiver");
        }
        return { ok: true, status: 200, bodyText: "ok" };
      },
    });

    await service.connectProvider("team_alpha", {
      provider: "HUBSPOT",
      accessToken: "hs_live_token_99999999",
      scopes: ["crm.objects.deals.write"],
      fieldMapping: { document_title: "dealname" },
    });

    const signingSecret = "whsec_zapier_secret_0987654321";
    await service.registerWebhookEndpoint("team_alpha", {
      targetUrl: "https://hooks.zapier.com/hooks/catch/42/pipeline",
      signingSecret,
      events: [
        "document.viewed",
        "lead.hot",
        "nda.signed",
        "payment.completed",
      ],
    });

    const events: CrmEventType[] = [
      "document.viewed",
      "lead.hot",
      "nda.signed",
      "payment.completed",
    ];

    for (const evtType of events) {
      const result = await service.dispatchEvent("team_alpha", {
        eventId: `evt_${evtType}_1`,
        eventType: evtType,
        documentId: "doc_101",
        documentTitle: "Series A Pitch Deck",
        contactEmail: "investor@vc.example",
        contactName: "Asha Rao",
        companyName: "Apex Ventures",
        dealValueCents: 2500000,
        currency: "USD",
      });

      assert.equal(result.outcomes.length, 1);
      assert.equal(result.outcomes[0].status, "DELIVERED");
      assert.equal(result.outcomes[0].httpStatus, 200);
      assert.equal(result.outcomes[0].deduplicated, false);

      const lastReq = sentRequests[sentRequests.length - 1];
      assert.equal(
        verifyWebhookSignature(
          lastReq.body,
          signingSecret,
          lastReq.headers["x-docusend-signature"],
        ),
        true,
      );
      const parsed = JSON.parse(lastReq.body) as {
        eventType: string;
        providers: {
          hubspot: { properties: Record<string, unknown> };
          pipedrive: { entity: string };
          automation: { zapierEvent: string; makeEvent: string };
        };
      };
      assert.equal(parsed.eventType, evtType);
      assert.equal(
        parsed.providers.hubspot.properties.dealname,
        "Series A Pitch Deck",
      );
      assert.equal(parsed.providers.automation.zapierEvent, evtType);
      assert.equal(parsed.providers.automation.makeEvent, evtType);
    }

    assert.equal(sentRequests.length, 4);

    // Repeat dispatch of same eventId must deduplicate without calling transport again
    const duplicateResult = await service.dispatchEvent("team_alpha", {
      eventId: "evt_lead.hot_1",
      eventType: "lead.hot",
      documentId: "doc_101",
    });
    assert.equal(duplicateResult.outcomes.length, 1);
    assert.equal(duplicateResult.outcomes[0].deduplicated, true);
    assert.equal(sentRequests.length, 4);

    // Transport failure must be recorded as FAILED
    shouldFailTransport = true;
    const failedResult = await service.dispatchEvent("team_alpha", {
      eventId: "evt_payment_fail_1",
      eventType: "payment.completed",
      documentId: "doc_202",
    });
    assert.equal(failedResult.outcomes.length, 1);
    assert.equal(failedResult.outcomes[0].status, "FAILED");
    assert.equal(failedResult.outcomes[0].httpStatus, null);
    assert.match(failedResult.outcomes[0].lastError ?? "", /ECONNREFUSED/);

    const attempts = await repo.listDeliveryAttempts("team_alpha");
    assert.equal(attempts.length, 5);
  });
});

describe("CRM Sync API Handlers (Auth & RBAC Enforcement)", () => {
  function buildService(): CrmSyncService {
    return new CrmSyncService({
      repository: new InMemoryCrmSyncRepository(),
      encryptionKey: TEST_MASTER_KEY,
    });
  }

  it("returns 401 for anonymous requests", async () => {
    const service = buildService();
    const req = new Request(
      "https://app.docusend.test/api/v2/teams/team_1/crm-sync/connections",
      { method: "GET" },
    );

    const res = await handleGetCrmConnections(req, "team_1", {
      service,
      authenticate: createAuthStub(null) as never,
    });
    assert.equal(res.status, 401);
  });

  it("returns 403 for spoofed identity headers without a verified session", async () => {
    const service = buildService();
    const req = new Request(
      "https://app.docusend.test/api/v2/teams/team_1/crm-sync/connections",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "team_1",
          "x-actor-roles": "ADMIN",
          "x-actor-permissions": "crm:write",
          "x-actor-id": "spoofed_user",
        },
        body: JSON.stringify({
          provider: "HUBSPOT",
          accessToken: "hs_token_12345678",
          scopes: ["crm.objects.deals.write"],
        }),
      },
    );

    const res = await handlePostCrmConnection(req, "team_1", {
      service,
      authenticate: createAuthStub(null) as never,
    });
    assert.equal(res.status, 403);
  });

  it("returns 403 for cross-tenant access", async () => {
    const service = buildService();
    const req = new Request(
      "https://app.docusend.test/api/v2/teams/team_other/crm-sync/webhooks",
      { method: "GET" },
    );

    const res = await handleGetCrmWebhooks(req, "team_other", {
      service,
      authenticate: createAuthStub({
        userId: "user_1",
        teamId: "team_1",
        role: "ADMIN",
      }) as never,
    });
    assert.equal(res.status, 403);
  });

  it("returns 403 when MEMBER attempts POST on connections or webhooks", async () => {
    const service = buildService();
    const memberAuth = createAuthStub({
      userId: "user_member",
      teamId: "team_1",
      role: "MEMBER",
    }) as never;

    const connRes = await handlePostCrmConnection(
      new Request(
        "https://app.docusend.test/api/v2/teams/team_1/crm-sync/connections",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: "HUBSPOT",
            accessToken: "hs_token_12345678",
            scopes: ["crm.objects.deals.write"],
          }),
        },
      ),
      "team_1",
      { service, authenticate: memberAuth },
    );
    assert.equal(connRes.status, 403);

    const whRes = await handlePostCrmWebhook(
      new Request(
        "https://app.docusend.test/api/v2/teams/team_1/crm-sync/webhooks",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            targetUrl: "https://hooks.make.com/abc123",
            signingSecret: "whsec_make_secret_1234567890",
            events: ["nda.signed"],
          }),
        },
      ),
      "team_1",
      { service, authenticate: memberAuth },
    );
    assert.equal(whRes.status, 403);
  });

  it("returns 201/200 for authorized ADMIN creating, listing, and revoking connections & webhooks", async () => {
    const service = buildService();
    const adminAuth = createAuthStub({
      userId: "user_admin",
      teamId: "team_1",
      role: "ADMIN",
    }) as never;

    // POST connection -> 201
    const postConnRes = await handlePostCrmConnection(
      new Request(
        "https://app.docusend.test/api/v2/teams/team_1/crm-sync/connections",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: "PIPEDRIVE",
            accessToken: "pd_live_token_12345678",
            scopes: ["deals:full", "contacts:full"],
          }),
        },
      ),
      "team_1",
      { service, authenticate: adminAuth },
    );
    assert.equal(postConnRes.status, 201);

    // GET connections -> 200
    const getConnRes = await handleGetCrmConnections(
      new Request(
        "https://app.docusend.test/api/v2/teams/team_1/crm-sync/connections",
        { method: "GET" },
      ),
      "team_1",
      { service, authenticate: adminAuth },
    );
    assert.equal(getConnRes.status, 200);
    const getConnJson = (await getConnRes.json()) as {
      connections: Array<{ provider: string; status: string }>;
    };
    assert.equal(getConnJson.connections.length, 1);
    assert.equal(getConnJson.connections[0].provider, "PIPEDRIVE");

    // DELETE connection -> 200
    const delConnRes = await handleDeleteCrmConnection(
      new Request(
        "https://app.docusend.test/api/v2/teams/team_1/crm-sync/connections?provider=PIPEDRIVE",
        { method: "DELETE" },
      ),
      "team_1",
      { service, authenticate: adminAuth },
    );
    assert.equal(delConnRes.status, 200);

    // POST webhook -> 201
    const postWhRes = await handlePostCrmWebhook(
      new Request(
        "https://app.docusend.test/api/v2/teams/team_1/crm-sync/webhooks",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            targetUrl: "https://hooks.zapier.com/hooks/catch/99/xyz",
            signingSecret: "whsec_admin_secret_1234567890",
            events: ["document.viewed", "payment.completed"],
          }),
        },
      ),
      "team_1",
      { service, authenticate: adminAuth },
    );
    assert.equal(postWhRes.status, 201);

    // GET webhooks -> 200
    const getWhRes = await handleGetCrmWebhooks(
      new Request(
        "https://app.docusend.test/api/v2/teams/team_1/crm-sync/webhooks",
        { method: "GET" },
      ),
      "team_1",
      { service, authenticate: adminAuth },
    );
    assert.equal(getWhRes.status, 200);
    const getWhJson = (await getWhRes.json()) as {
      webhooks: Array<{ targetUrl: string; events: string[] }>;
    };
    assert.equal(getWhJson.webhooks.length, 1);
    assert.equal(
      getWhJson.webhooks[0].targetUrl,
      "https://hooks.zapier.com/hooks/catch/99/xyz",
    );
  });
});
