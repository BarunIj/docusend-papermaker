import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { createPostCloseVaultHandlers } from "@/app/api/v2/docusend_papermaker/post-close-vault/handlers";
import {
  InMemoryPostCloseVaultRepository,
  PostCloseVaultService,
  PrismaPostCloseVaultRepository,
  sha256Hex,
  type PrismaClientLike,
} from "../index";

const TEST_SECRET = "test-post-close-vault-signing-secret-32chars!!";
const BASE_URL =
  "https://app.example.com/api/v2/docusend_papermaker/post-close-vault";

function makeAuthDeps(options?: {
  sessionUserId?: string | null;
  role?: string;
  status?: string;
  blockedAt?: Date | null;
  memberTeamId?: string;
}) {
  const sessionUserId =
    options?.sessionUserId === undefined
      ? "user_admin_1"
      : options.sessionUserId;
  return {
    getSessionUserId: async () => sessionUserId,
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (userId: string, teamId: string) => {
      if (!sessionUserId || userId !== sessionUserId) return null;
      if (options?.memberTeamId && teamId !== options.memberTeamId) return null;
      return {
        role: options?.role ?? "ADMIN",
        status: options?.status ?? "ACTIVE",
        blockedAt: options?.blockedAt ?? null,
      };
    },
  };
}

describe("R35-F69 Post-Close Transition & Earnout Handover Vault", () => {
  let prevSecret: string | undefined;

  beforeEach(() => {
    prevSecret = process.env.POST_CLOSE_VAULT_SECRET;
    process.env.POST_CLOSE_VAULT_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    if (prevSecret === undefined) {
      delete process.env.POST_CLOSE_VAULT_SECRET;
    } else {
      process.env.POST_CLOSE_VAULT_SECRET = prevSecret;
    }
  });

  it("calls prisma.postCloseHandoverVault and prisma.postCloseHandoverUsageEvent via PrismaPostCloseVaultRepository", async () => {
    const calls: string[] = [];
    const now = new Date();
    const fakeRow = {
      id: "vault_prisma_1",
      teamId: "team_a",
      dealId: "deal_1",
      title: "Acme Acquisition Binder",
      status: "DRAFT",
      storageTier: "R2_COLD_ARCHIVE",
      wormSealed: false,
      wormRetentionUntil: new Date(now.getTime() + 7 * 365 * 86400_000),
      closingBinderDigest: sha256Hex("pdf-a-bytes"),
      covenantsJson: [],
      earnoutMilestonesJson: [],
      idempotencyKey: "idem_p1",
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const fakeEvent = {
      id: "evt_prisma_1",
      teamId: "team_a",
      vaultId: "vault_prisma_1",
      actorId: "user_1",
      eventType: "VAULT_CREATED",
      units: 1,
      idempotencyKey: "create:idem_p1",
      eventHash: sha256Hex("evt"),
      metadataJson: {},
      createdAt: now,
    };

    const mockPrisma: PrismaClientLike = {
      postCloseHandoverVault: {
        findFirst: async () => {
          calls.push("vault.findFirst");
          return fakeRow;
        },
        findUnique: async () => {
          calls.push("vault.findUnique");
          return null;
        },
        findMany: async () => {
          calls.push("vault.findMany");
          return [fakeRow];
        },
        create: async () => {
          calls.push("vault.create");
          return fakeRow;
        },
        updateMany: async () => {
          calls.push("vault.updateMany");
          return { count: 1 };
        },
        deleteMany: async () => {
          calls.push("vault.deleteMany");
          return { count: 1 };
        },
      },
      postCloseHandoverUsageEvent: {
        findUnique: async () => {
          calls.push("event.findUnique");
          return null;
        },
        create: async () => {
          calls.push("event.create");
          return fakeEvent;
        },
        findMany: async () => {
          calls.push("event.findMany");
          return [fakeEvent];
        },
        deleteMany: async () => {
          calls.push("event.deleteMany");
          return { count: 1 };
        },
      },
    };

    const repo = new PrismaPostCloseVaultRepository(mockPrisma);
    const service = new PostCloseVaultService({ repository: repo });

    const created = await service.createVault({
      teamId: "team_a",
      actorId: "user_1",
      dealId: "deal_1",
      title: "Acme Acquisition Binder",
      closingBinderDigest: "pdf-a-bytes",
      idempotencyKey: "idem_p1",
    });

    assert.equal(created.deduplicated, false);
    assert.equal(created.vault.id, "vault_prisma_1");
    assert.ok(calls.includes("vault.create"));
    assert.ok(calls.includes("event.create"));
  });

  it("enforces real requireTeamAuth (401 unauthenticated, 403 spoofed header, 403 wrong role)", async () => {
    const repo = new InMemoryPostCloseVaultRepository();
    const service = new PostCloseVaultService({ repository: repo });

    const unauthHandlers = createPostCloseVaultHandlers({
      service,
      authDeps: makeAuthDeps({ sessionUserId: null }),
    });
    const res401 = await unauthHandlers.GET(
      new Request(`${BASE_URL}?teamId=team_a`),
    );
    assert.equal(res401.status, 401);
    assert.equal(res401.headers.get("cache-control"), "no-store");

    const spoofRes = await unauthHandlers.GET(
      new Request(`${BASE_URL}?teamId=team_a`, {
        headers: { "x-tenant-id": "team_a" },
      }),
    );
    assert.equal(spoofRes.status, 403);

    const memberHandlers = createPostCloseVaultHandlers({
      service,
      authDeps: makeAuthDeps({ role: "MEMBER" }),
    });
    const res403 = await memberHandlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          dealId: "deal_1",
          title: "Restricted Vault",
          closingBinderDigest: sha256Hex("binder"),
        }),
      }),
    );
    assert.equal(res403.status, 403);
  });

  it("returns 400 on Zod validation failure", async () => {
    const handlers = createPostCloseVaultHandlers({
      service: new PostCloseVaultService({
        repository: new InMemoryPostCloseVaultRepository(),
      }),
      authDeps: makeAuthDeps(),
    });
    const res = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          // missing dealId, title, closingBinderDigest
        }),
      }),
    );
    assert.equal(res.status, 400);
    const json = (await res.json()) as { error: string };
    assert.equal(json.error, "VALIDATION_ERROR");
  });

  it("enforces 7-year WORM retention lock rejecting premature delete and digest tamper with 409", async () => {
    const handlers = createPostCloseVaultHandlers({
      service: new PostCloseVaultService({
        repository: new InMemoryPostCloseVaultRepository(),
      }),
      authDeps: makeAuthDeps(),
    });

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          dealId: "deal_worm",
          title: "Sealed Binder",
          storageTier: "S3_GLACIER_DEEP",
          wormSealed: true,
          closingBinderDigest: sha256Hex("original-pdf-a"),
        }),
      }),
    );
    assert.equal(createRes.status, 201);
    const { vault } = (await createRes.json()) as {
      vault: { id: string; version: number; wormSealed: boolean };
    };
    assert.equal(vault.wormSealed, true);

    const tamperRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          id: vault.id,
          expectedVersion: vault.version,
          closingBinderDigest: sha256Hex("tampered-pdf-a"),
        }),
      }),
    );
    assert.equal(tamperRes.status, 409);
    const tamperJson = (await tamperRes.json()) as { error: string };
    assert.equal(tamperJson.error, "WORM_RETENTION_LOCKED");

    const delRes = await handlers.DELETE(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          id: vault.id,
          expectedVersion: vault.version,
        }),
      }),
    );
    assert.equal(delRes.status, 409);
    const delJson = (await delRes.json()) as { error: string };
    assert.equal(delJson.error, "WORM_RETENTION_LOCKED");
  });

  it("rejects cyclic earnout milestone DAG with 400 MILESTONE_DAG_CYCLE", async () => {
    const handlers = createPostCloseVaultHandlers({
      service: new PostCloseVaultService({
        repository: new InMemoryPostCloseVaultRepository(),
      }),
      authDeps: makeAuthDeps(),
    });

    const res = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          dealId: "deal_dag",
          title: "Cyclic Milestones",
          closingBinderDigest: sha256Hex("binder"),
          earnoutMilestones: [
            { id: "m1", title: "M1", status: "PENDING", dependsOn: ["m2"] },
            { id: "m2", title: "M2", status: "PENDING", dependsOn: ["m3"] },
            { id: "m3", title: "M3", status: "PENDING", dependsOn: ["m1"] },
          ],
        }),
      }),
    );
    assert.equal(res.status, 400);
    const json = (await res.json()) as { error: string };
    assert.equal(json.error, "MILESTONE_DAG_CYCLE");
  });

  it("deduplicates Idempotency-Key and rejects optimistic lock conflicts with 409", async () => {
    const handlers = createPostCloseVaultHandlers({
      service: new PostCloseVaultService({
        repository: new InMemoryPostCloseVaultRepository(),
      }),
      authDeps: makeAuthDeps(),
    });

    const reqBody = {
      teamId: "team_a",
      dealId: "deal_idem",
      title: "Idempotent Vault",
      closingBinderDigest: sha256Hex("binder"),
      idempotencyKey: "key-123",
    };

    const first = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(reqBody),
      }),
    );
    assert.equal(first.status, 201);
    const firstJson = (await first.json()) as {
      vault: { id: string; version: number };
      deduplicated: boolean;
    };
    assert.equal(firstJson.deduplicated, false);

    const second = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(reqBody),
      }),
    );
    assert.equal(second.status, 200);
    const secondJson = (await second.json()) as {
      vault: { id: string };
      deduplicated: boolean;
    };
    assert.equal(secondJson.deduplicated, true);
    assert.equal(secondJson.vault.id, firstJson.vault.id);

    const conflict = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          id: firstJson.vault.id,
          expectedVersion: 99,
          title: "Stale Update",
        }),
      }),
    );
    assert.equal(conflict.status, 409);
    const conflictJson = (await conflict.json()) as { error: string };
    assert.equal(conflictJson.error, "OPTIMISTIC_LOCK_CONFLICT");
  });

  it("enforces per-tenant rate limiter (429) and circuit breaker (503)", async () => {
    const rateLimiter = new TenantTokenBucketRateLimiter(1, 0.001);
    const rateLimitedHandlers = createPostCloseVaultHandlers({
      service: new PostCloseVaultService({
        repository: new InMemoryPostCloseVaultRepository(),
        rateLimiter,
      }),
      authDeps: makeAuthDeps(),
    });

    const okRes = await rateLimitedHandlers.GET(
      new Request(`${BASE_URL}?teamId=team_rl`),
    );
    assert.equal(okRes.status, 200);
    const rlRes = await rateLimitedHandlers.GET(
      new Request(`${BASE_URL}?teamId=team_rl`),
    );
    assert.equal(rlRes.status, 429);

    const failingRepo = new InMemoryPostCloseVaultRepository();
    failingRepo.list = async () => {
      throw new Error("DB connection failed");
    };
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const breakerHandlers = createPostCloseVaultHandlers({
      service: new PostCloseVaultService({
        repository: failingRepo,
        circuitBreaker: breaker,
      }),
      authDeps: makeAuthDeps(),
    });

    for (let i = 0; i < 5; i++) {
      const r = await breakerHandlers.GET(
        new Request(`${BASE_URL}?teamId=team_cb`),
      );
      assert.equal(r.status, 500);
    }
    const openRes = await breakerHandlers.GET(
      new Request(`${BASE_URL}?teamId=team_cb`),
    );
    assert.equal(openRes.status, 503);
    const openJson = (await openRes.json()) as { error: string };
    assert.equal(openJson.error, "CIRCUIT_BREAKER_OPEN");
  });

  it("fails closed with 500 EnvConfigError when signing secret is missing", async () => {
    delete process.env.POST_CLOSE_VAULT_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    const handlers = createPostCloseVaultHandlers({
      service: new PostCloseVaultService({
        repository: new InMemoryPostCloseVaultRepository(),
      }),
      authDeps: makeAuthDeps(),
    });

    const res = await handlers.GET(new Request(`${BASE_URL}?teamId=team_a`));
    assert.equal(res.status, 500);
    const json = (await res.json()) as { error: string };
    assert.equal(json.error, "ENV_CONFIG_ERROR");
  });

  it("cascading deletes unsealed vault and prevents resurrection", async () => {
    const repo = new InMemoryPostCloseVaultRepository();
    const handlers = createPostCloseVaultHandlers({
      service: new PostCloseVaultService({ repository: repo }),
      authDeps: makeAuthDeps(),
    });

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          dealId: "deal_del",
          title: "Unsealed Draft Vault",
          wormSealed: false,
          closingBinderDigest: sha256Hex("draft-binder"),
        }),
      }),
    );
    assert.equal(createRes.status, 201);
    const { vault } = (await createRes.json()) as {
      vault: { id: string; version: number };
    };

    const delRes = await handlers.DELETE(
      new Request(BASE_URL, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          id: vault.id,
          expectedVersion: vault.version,
        }),
      }),
    );
    assert.equal(delRes.status, 200);

    const getRes = await handlers.GET(
      new Request(`${BASE_URL}?teamId=team_a&id=${vault.id}`),
    );
    assert.equal(getRes.status, 404);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          id: vault.id,
          expectedVersion: vault.version,
          title: "Resurrection Attempt",
        }),
      }),
    );
    assert.equal(patchRes.status, 404);

    const remainingEvents = await repo.listUsageEvents("team_a", vault.id);
    assert.equal(remainingEvents.length, 0);
  });
});
