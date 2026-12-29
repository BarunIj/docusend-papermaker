import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { TenantTokenBucketRateLimiter } from "@/lib/api/v2/docusend-env";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  handleDeleteLiveCobrowsing,
  handleGetLiveCobrowsing,
  handlePatchLiveCobrowsing,
  handlePostLiveCobrowsing,
} from "@/app/api/v2/docusend_papermaker/live-cobrowsing/handlers";
import {
  InMemoryLiveCobrowsingRepository,
  LiveCobrowsingService,
  PrismaLiveCobrowsingRepository,
  verifySessionStateSignature,
} from "../index";

const TEST_SECRET = "live-cobrowsing-test-secret-0123456789";

function makeAuthDeps(overrides?: Partial<AuthDependencies>): AuthDependencies {
  return {
    getSessionUserId: async () => "user_host_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

function makeRequest(
  method: string,
  url: string,
  body?: Record<string, unknown>,
  headers?: Record<string, string>,
): Request {
  return new Request(url, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(headers ?? {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

describe("R35-F66 Live Co-Browsing & Guided Investor Walkthrough", () => {
  const originalEnv = process.env.LIVE_COBROWSING_SECRET;

  beforeEach(() => {
    process.env.LIVE_COBROWSING_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.LIVE_COBROWSING_SECRET;
    } else {
      process.env.LIVE_COBROWSING_SECRET = originalEnv;
    }
  });

  it("calls prisma.liveCobrowsingSession and prisma.liveCobrowsingUsageEvent in PrismaLiveCobrowsingRepository", async () => {
    const calls: string[] = [];
    const now = new Date();
    const fakeSession = {
      id: "lcb_db_1",
      teamId: "team_a",
      dataroomId: "dr_1",
      documentId: "doc_1",
      hostUserId: "user_host_1",
      title: "Series A Deck Walkthrough",
      status: "ACTIVE",
      currentPage: 1,
      pointerX: 10,
      pointerY: 20,
      pointerSyncMs: 25,
      reconnectSequence: 0,
      actionItemsJson: [],
      telemetryJson: {},
      idempotencyKey: "idem_1",
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const mockPrisma = {
      liveCobrowsingSession: {
        findFirst: async () => {
          calls.push("session.findFirst");
          return fakeSession;
        },
        findMany: async () => {
          calls.push("session.findMany");
          return [fakeSession];
        },
        create: async () => {
          calls.push("session.create");
          return fakeSession;
        },
        updateMany: async () => {
          calls.push("session.updateMany");
          return { count: 1 };
        },
        deleteMany: async () => {
          calls.push("session.deleteMany");
          return { count: 1 };
        },
      },
      liveCobrowsingUsageEvent: {
        findFirst: async () => {
          calls.push("usage.findFirst");
          return null;
        },
        findMany: async () => {
          calls.push("usage.findMany");
          return [];
        },
        create: async () => {
          calls.push("usage.create");
          return {
            id: "evt_1",
            teamId: "team_a",
            sessionId: "lcb_db_1",
            actorId: "user_host_1",
            eventType: "SESSION_CREATED",
            units: 1,
            idempotencyKey: "create:idem_1",
            eventHash: "abc",
            metadataJson: {},
            createdAt: now,
          };
        },
        deleteMany: async () => {
          calls.push("usage.deleteMany");
          return { count: 2 };
        },
      },
    };

    const repo = new PrismaLiveCobrowsingRepository(mockPrisma);
    const created = await repo.createSession({
      teamId: "team_a",
      dataroomId: "dr_1",
      documentId: "doc_1",
      hostUserId: "user_host_1",
      title: "Series A Deck Walkthrough",
      status: "ACTIVE",
      currentPage: 1,
      pointerX: 10,
      pointerY: 20,
      pointerSyncMs: 25,
      reconnectSequence: 0,
      actionItemsJson: [],
      telemetryJson: {},
      idempotencyKey: "idem_1",
    });
    assert.equal(created.id, "lcb_db_1");

    await repo.appendUsageEvent({
      teamId: "team_a",
      sessionId: "lcb_db_1",
      actorId: "user_host_1",
      eventType: "SESSION_CREATED",
      units: 1,
      idempotencyKey: "create:idem_1",
      eventHash: "abc",
      metadataJson: {},
    });

    await repo.updateSessionOptimistic({
      teamId: "team_a",
      sessionId: "lcb_db_1",
      expectedVersion: 1,
      data: { currentPage: 2 },
    });

    const del = await repo.deleteSessionCascade("team_a", "lcb_db_1");
    assert.equal(del.deletedSession, true);
    assert.equal(del.deletedUsageEvents, 2);
    assert.ok(calls.includes("session.create"));
    assert.ok(calls.includes("usage.create"));
    assert.ok(calls.includes("session.updateMany"));
    assert.ok(calls.includes("usage.deleteMany"));
    assert.ok(calls.includes("session.deleteMany"));
  });

  it("enforces real requireTeamAuth: 401 unauthenticated, 403 spoofed header, 403 unauthorized role", async () => {
    const service = new LiveCobrowsingService({
      repository: new InMemoryLiveCobrowsingRepository(),
    });

    const unauthRes = await handleGetLiveCobrowsing(
      makeRequest(
        "GET",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing?teamId=team_a",
      ),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    const spoofRes = await handleGetLiveCobrowsing(
      makeRequest(
        "GET",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing?teamId=team_a",
        undefined,
        { "x-tenant-id": "team_evil" },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(spoofRes.status, 403);

    const roleRes = await handleDeleteLiveCobrowsing(
      makeRequest(
        "DELETE",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing?teamId=team_a&sessionId=lcb_1",
      ),
      {
        service,
        authDeps: makeAuthDeps({
          findUserTeamMembership: async () => ({
            role: "MEMBER",
            status: "ACTIVE",
            blockedAt: null,
          }),
        }),
      },
    );
    assert.equal(roleRes.status, 403);
  });

  it("returns 400 on invalid Zod payload and 500 fail-closed when signing secret is missing", async () => {
    const service = new LiveCobrowsingService({
      repository: new InMemoryLiveCobrowsingRepository(),
    });

    const badRes = await handlePostLiveCobrowsing(
      makeRequest(
        "POST",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing",
        { teamId: "team_a" },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(badRes.status, 400);

    delete process.env.LIVE_COBROWSING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    const envRes = await handleGetLiveCobrowsing(
      makeRequest(
        "GET",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing?teamId=team_a",
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(envRes.status, 500);
    const body = (await envRes.json()) as { error: string };
    assert.equal(body.error, "ENV_CONFIG_ERROR");
  });

  it("supports idempotency deduplication, pointer sync SLA, reconnect reconciliation, R38 action items, optimistic locking 409, CloudEvents/SSE, and cascading delete", async () => {
    process.env.LIVE_COBROWSING_SECRET = TEST_SECRET;
    const repo = new InMemoryLiveCobrowsingRepository();
    const service = new LiveCobrowsingService({ repository: repo });
    const authDeps = makeAuthDeps();

    // 1. Create (201)
    const createRes = await handlePostLiveCobrowsing(
      makeRequest(
        "POST",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing",
        {
          teamId: "team_a",
          dataroomId: "dr_100",
          documentId: "doc_200",
          title: "Investor Q4 Walkthrough",
          pointerSyncMs: 28,
          actionItems: [{ text: "Send updated cap table" }],
        },
        { "idempotency-key": "idem-create-1" },
      ),
      { service, authDeps },
    );
    assert.equal(createRes.status, 201);
    const createdPayload = (await createRes.json()) as {
      session: {
        id: string;
        teamId: string;
        documentId: string;
        status: string;
        currentPage: number;
        pointerX: number;
        pointerY: number;
        pointerSlaMet: boolean;
        reconnectSequence: number;
        version: number;
        signature: string;
        actionItems: Array<{ source: string; text: string }>;
      };
      replayed: boolean;
      cloudEvent: { specversion: string; type: string };
    };
    assert.equal(createdPayload.replayed, false);
    assert.equal(createdPayload.session.pointerSlaMet, true);
    assert.equal(
      createdPayload.session.actionItems[0]?.source,
      "R38_AUTO_LOGGED",
    );
    assert.equal(createdPayload.cloudEvent.specversion, "1.0");
    assert.equal(
      verifySessionStateSignature(
        createdPayload.session,
        createdPayload.session.signature,
        TEST_SECRET,
      ),
      true,
    );

    // 2. Idempotency replay (200)
    const replayRes = await handlePostLiveCobrowsing(
      makeRequest(
        "POST",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing",
        {
          teamId: "team_a",
          dataroomId: "dr_100",
          documentId: "doc_200",
          title: "Investor Q4 Walkthrough",
        },
        { "idempotency-key": "idem-create-1" },
      ),
      { service, authDeps },
    );
    assert.equal(replayRes.status, 200);
    const replayPayload = (await replayRes.json()) as {
      replayed: boolean;
      session: { id: string };
    };
    assert.equal(replayPayload.replayed, true);
    assert.equal(replayPayload.session.id, createdPayload.session.id);

    // 3. Reconnect reconciliation + host cursor sync (200)
    const patchRes = await handlePatchLiveCobrowsing(
      makeRequest(
        "PATCH",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing",
        {
          teamId: "team_a",
          sessionId: createdPayload.session.id,
          expectedVersion: 1,
          currentPage: 4,
          pointerX: 42.5,
          pointerY: 77.2,
          pointerSyncMs: 35,
          reconnectSequence: 1,
          appendActionItem: { text: "Schedule CFO follow-up" },
        },
      ),
      { service, authDeps },
    );
    assert.equal(patchRes.status, 200);
    const patchPayload = (await patchRes.json()) as {
      reconciled: boolean;
      session: {
        version: number;
        reconnectSequence: number;
        currentPage: number;
        actionItems: unknown[];
      };
    };
    assert.equal(patchPayload.reconciled, true);
    assert.equal(patchPayload.session.version, 2);
    assert.equal(patchPayload.session.reconnectSequence, 1);
    assert.equal(patchPayload.session.currentPage, 4);
    assert.equal(patchPayload.session.actionItems.length, 2);

    // 4. Optimistic locking conflict (409)
    const conflictRes = await handlePatchLiveCobrowsing(
      makeRequest(
        "PATCH",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing",
        {
          teamId: "team_a",
          sessionId: createdPayload.session.id,
          expectedVersion: 1,
          currentPage: 5,
        },
      ),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);

    // 5. SSE stream output
    const sseRes = await handleGetLiveCobrowsing(
      makeRequest(
        "GET",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing?teamId=team_a&format=sse",
      ),
      { service, authDeps },
    );
    assert.equal(sseRes.status, 200);
    assert.ok(
      sseRes.headers.get("content-type")?.includes("text/event-stream"),
    );
    const sseText = await sseRes.text();
    assert.ok(sseText.includes("event: cobrowsing.state"));
    assert.ok(sseText.includes("event: cobrowsing.done"));

    // 6. Cascading delete prevents resurrection
    const deleteRes = await handleDeleteLiveCobrowsing(
      makeRequest(
        "DELETE",
        `https://example.com/api/v2/docusend_papermaker/live-cobrowsing?teamId=team_a&sessionId=${createdPayload.session.id}`,
      ),
      { service, authDeps },
    );
    assert.equal(deleteRes.status, 200);
    const delPayload = (await deleteRes.json()) as {
      deleted: boolean;
      deletedUsageEvents: number;
    };
    assert.equal(delPayload.deleted, true);
    assert.ok(delPayload.deletedUsageEvents >= 2);

    const resurrectRes = await handlePatchLiveCobrowsing(
      makeRequest(
        "PATCH",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing",
        {
          teamId: "team_a",
          sessionId: createdPayload.session.id,
          expectedVersion: 2,
          currentPage: 9,
        },
      ),
      { service, authDeps },
    );
    assert.equal(resurrectRes.status, 404);
  });

  it("enforces per-tenant 429 rate limit and 503 circuit breaker isolation", async () => {
    const repo = new InMemoryLiveCobrowsingRepository();
    const rateLimiter = new TenantTokenBucketRateLimiter(1, 0);
    const service = new LiveCobrowsingService({
      repository: repo,
      rateLimiter,
    });
    const authDeps = makeAuthDeps();

    const first = await handleGetLiveCobrowsing(
      makeRequest(
        "GET",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing?teamId=team_limited",
      ),
      { service, authDeps },
    );
    assert.equal(first.status, 200);

    const limited = await handleGetLiveCobrowsing(
      makeRequest(
        "GET",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing?teamId=team_limited",
      ),
      { service, authDeps },
    );
    assert.equal(limited.status, 429);

    const cbService = new LiveCobrowsingService({ repository: repo });
    for (let i = 0; i < 5; i += 1) {
      cbService.recordTenantFailure("team_broken");
    }
    const openRes = await handleGetLiveCobrowsing(
      makeRequest(
        "GET",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing?teamId=team_broken",
      ),
      { service: cbService, authDeps },
    );
    assert.equal(openRes.status, 503);

    const healthyTenant = await handleGetLiveCobrowsing(
      makeRequest(
        "GET",
        "https://example.com/api/v2/docusend_papermaker/live-cobrowsing?teamId=team_healthy",
      ),
      { service: cbService, authDeps },
    );
    assert.equal(healthyTenant.status, 200);
  });
});
