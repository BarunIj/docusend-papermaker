import { createCapTableSandboxHandlers } from "@/app/api/v2/docusend_papermaker/captable-sandbox/handlers";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import {
  CapTableSandboxError,
  CapTableSandboxService,
  InMemoryCapTableSandboxRepository,
  PrismaCapTableSandboxRepository,
  computeDeterministicScenario,
  computeGoldenCellParityHash,
  verifyGoldenCellParity,
} from "../index";

const TEST_SECRET = "test-captable-sandbox-secret-0123456789abcdef";

function makeAuthDeps(overrides?: {
  userId?: string | null;
  role?: string;
  status?: string;
  blockedAt?: Date | null;
  tokenTeamId?: string;
}) {
  return {
    getSessionUserId: async () =>
      overrides?.userId !== undefined ? overrides.userId : "user-1",
    findRestrictedToken: async () =>
      overrides?.tokenTeamId
        ? {
            teamId: overrides.tokenTeamId,
            userId: "token-user-1",
            subjectType: "user",
            mode: "live",
            scopes: "apis.all",
            expires: new Date(Date.now() + 60_000),
          }
        : null,
    findUserTeamMembership: async () => ({
      role: overrides?.role ?? "ADMIN",
      status: overrides?.status ?? "ACTIVE",
      blockedAt: overrides?.blockedAt ?? null,
    }),
  };
}

describe("R35-F68 Dynamic Cap-Table & Financial Model Sandbox", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.CAPTABLE_SANDBOX_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("calls prisma.capTableSandboxModel and prisma.capTableSandboxUsageEvent via PrismaCapTableSandboxRepository", async () => {
    const calls: string[] = [];
    const mockModel = {
      id: "m-1",
      teamId: "team-a",
      dataroomId: "dr-1",
      name: "Series A",
      status: "ACTIVE",
      preMoneyValuationUsd: 10_000_000,
      newInvestmentUsd: 2_500_000,
      optionPoolPct: 10,
      revenueGrowthPct: 45,
      grossMarginPct: 75,
      boundsJson: {},
      scenarioOutputJson: {},
      goldenCellParityHash: "abc",
      allowRawSheetExport: false,
      idempotencyKey: "k-1",
      version: 1,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const mockEvent = {
      id: "e-1",
      teamId: "team-a",
      modelId: "m-1",
      actorId: "user-1",
      eventType: "MODEL_CREATED",
      units: 1,
      idempotencyKey: "k-1:create",
      eventHash: "def",
      metadataJson: {},
      createdAt: new Date(),
    };

    const fakePrisma = {
      capTableSandboxModel: {
        findFirst: async () => {
          calls.push("model.findFirst");
          return mockModel;
        },
        findUnique: async () => {
          calls.push("model.findUnique");
          return mockModel;
        },
        findMany: async () => {
          calls.push("model.findMany");
          return [mockModel];
        },
        create: async () => {
          calls.push("model.create");
          return mockModel;
        },
        updateMany: async () => {
          calls.push("model.updateMany");
          return { count: 1 };
        },
        deleteMany: async () => {
          calls.push("model.deleteMany");
          return { count: 1 };
        },
      },
      capTableSandboxUsageEvent: {
        findUnique: async () => {
          calls.push("event.findUnique");
          return mockEvent;
        },
        findMany: async () => {
          calls.push("event.findMany");
          return [mockEvent];
        },
        create: async () => {
          calls.push("event.create");
          return mockEvent;
        },
        deleteMany: async () => {
          calls.push("event.deleteMany");
          return { count: 1 };
        },
      },
    };

    const repo = new PrismaCapTableSandboxRepository(fakePrisma);
    await repo.createModel({
      teamId: "team-a",
      dataroomId: "dr-1",
      name: "Series A",
      status: "ACTIVE",
      preMoneyValuationUsd: 10_000_000,
      newInvestmentUsd: 2_500_000,
      optionPoolPct: 10,
      revenueGrowthPct: 45,
      grossMarginPct: 75,
      boundsJson: {},
      scenarioOutputJson: {},
      goldenCellParityHash: "abc",
      allowRawSheetExport: false,
      idempotencyKey: "k-1",
    });
    await repo.findModelById("team-a", "m-1");
    await repo.findModelByIdempotencyKey("team-a", "k-1");
    await repo.listModels("team-a");
    await repo.updateModelWithVersion({
      id: "m-1",
      teamId: "team-a",
      expectedVersion: 1,
      data: { name: "Series A Updated" },
    });
    await repo.createUsageEvent({
      teamId: "team-a",
      modelId: "m-1",
      actorId: "user-1",
      eventType: "MODEL_CREATED",
      units: 1,
      idempotencyKey: "k-1:create",
      eventHash: "def",
      metadataJson: {},
    });
    await repo.findUsageEventByIdempotencyKey("team-a", "k-1:create");
    await repo.listUsageEvents("team-a", "m-1");
    await repo.deleteModelCascade("team-a", "m-1");

    assert.ok(calls.includes("model.create"));
    assert.ok(calls.includes("model.findFirst"));
    assert.ok(calls.includes("model.updateMany"));
    assert.ok(calls.includes("event.create"));
    assert.ok(calls.includes("event.deleteMany"));
    assert.ok(calls.includes("model.deleteMany"));
  });

  it("enforces deterministic scenario calculation, bounds capping, and golden-cell parity verification", () => {
    const out = computeDeterministicScenario({
      preMoneyValuationUsd: 10_000_000,
      newInvestmentUsd: 2_500_000,
      optionPoolPct: 10,
      revenueGrowthPct: 50,
      grossMarginPct: 80,
      baseArrUsd: 1_000_000,
    });

    assert.equal(out.postMoneyValuationUsd, 12_500_000);
    assert.equal(out.investorOwnershipPct, 20);
    assert.equal(out.optionPoolDilutionPct, 8);
    assert.equal(out.existingHoldersOwnershipPct, 72);
    assert.equal(out.allowRawSheetExport, false);
    assert.equal(out.projections.length, 3);
    assert.equal(out.projections[0].arrUsd, 1_500_000);
    assert.equal(out.projections[0].grossProfitUsd, 1_200_000);

    const hash = computeGoldenCellParityHash(out);
    assert.equal(verifyGoldenCellParity(out, hash).valid, true);
    assert.equal(
      verifyGoldenCellParity(
        { ...out, postMoneyValuationUsd: 99_999_999 },
        hash,
      ).valid,
      false,
    );

    assert.throws(
      () =>
        computeDeterministicScenario({
          preMoneyValuationUsd: 10_000_000,
          newInvestmentUsd: 2_500_000,
          optionPoolPct: 99,
          revenueGrowthPct: 50,
          grossMarginPct: 80,
        }),
      (err: unknown) =>
        err instanceof CapTableSandboxError && err.httpStatus === 400,
    );
  });

  it("handles real requireTeamAuth (401/403), Zod 400, and 0 raw .xlsx export enforcement", async () => {
    const service = new CapTableSandboxService({
      repository: new InMemoryCapTableSandboxRepository(),
    });
    const unauthHandlers = createCapTableSandboxHandlers({
      service,
      authDeps: makeAuthDeps({ userId: null }),
    });

    const unauthRes = await unauthHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/captable-sandbox?teamId=team-a",
      ),
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    const spoofedRes = await unauthHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/captable-sandbox?teamId=team-a",
        {
          headers: { "x-tenant-id": "team-evil" },
        },
      ),
    );
    assert.equal(spoofedRes.status, 403);

    const memberHandlers = createCapTableSandboxHandlers({
      service,
      authDeps: makeAuthDeps({ role: "MEMBER" }),
    });
    const forbiddenCreate = await memberHandlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/captable-sandbox",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "ik-1",
          },
          body: JSON.stringify({
            teamId: "team-a",
            dataroomId: "dr-1",
            name: "Unauthorized",
            preMoneyValuationUsd: 10_000_000,
            newInvestmentUsd: 2_000_000,
            optionPoolPct: 10,
          }),
        },
      ),
    );
    assert.equal(forbiddenCreate.status, 403);

    const adminHandlers = createCapTableSandboxHandlers({
      service,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    });
    const badZod = await adminHandlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/captable-sandbox",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ teamId: "team-a" }),
        },
      ),
    );
    assert.equal(badZod.status, 400);

    const rawExportGet = await adminHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/captable-sandbox?teamId=team-a&exportFormat=xlsx",
      ),
    );
    assert.equal(rawExportGet.status, 403);

    const rawExportPost = await adminHandlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/captable-sandbox",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "ik-raw",
          },
          body: JSON.stringify({
            teamId: "team-a",
            dataroomId: "dr-1",
            name: "Raw Attempt",
            preMoneyValuationUsd: 10_000_000,
            newInvestmentUsd: 2_000_000,
            optionPoolPct: 10,
            allowRawSheetExport: true,
          }),
        },
      ),
    );
    assert.equal(rawExportPost.status, 403);
  });

  it("enforces idempotency deduplication, optimistic locking 409, and cascading delete preventing resurrection", async () => {
    const repo = new InMemoryCapTableSandboxRepository();
    const service = new CapTableSandboxService({ repository: repo });
    const handlers = createCapTableSandboxHandlers({
      service,
      authDeps: makeAuthDeps({ role: "ADMIN" }),
    });

    const createReq = () =>
      new Request(
        "http://localhost/api/v2/docusend_papermaker/captable-sandbox",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "idem-1",
          },
          body: JSON.stringify({
            teamId: "team-a",
            dataroomId: "dr-1",
            name: "Seed Model",
            preMoneyValuationUsd: 8_000_000,
            newInvestmentUsd: 2_000_000,
            optionPoolPct: 10,
          }),
        },
      );

    const firstRes = await handlers.POST(createReq());
    assert.equal(firstRes.status, 201);
    const firstBody = await firstRes.json();
    assert.equal(firstBody.goldenCellParity.valid, true);
    assert.equal(firstBody.model.allowRawSheetExport, false);

    const replayRes = await handlers.POST(createReq());
    assert.equal(replayRes.status, 200);
    const replayBody = await replayRes.json();
    assert.equal(replayBody.replayed, true);
    assert.equal(replayBody.model.id, firstBody.model.id);

    const eventsAfterReplay = await repo.listUsageEvents(
      "team-a",
      firstBody.model.id,
    );
    assert.equal(eventsAfterReplay.length, 1);

    // Optimistic locking conflict (wrong expectedVersion)
    const conflictRes = await handlers.PATCH(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/captable-sandbox",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-a",
            id: firstBody.model.id,
            expectedVersion: 99,
            name: "Stale Update",
          }),
        },
      ),
    );
    assert.equal(conflictRes.status, 409);

    // Cascading delete prevents resurrection
    const delRes = await handlers.DELETE(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/captable-sandbox?teamId=team-a&id=${firstBody.model.id}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(delRes.status, 200);

    const afterDeleteGet = await handlers.GET(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/captable-sandbox?teamId=team-a&id=${firstBody.model.id}`,
      ),
    );
    assert.equal(afterDeleteGet.status, 404);

    const afterDeletePatch = await handlers.PATCH(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/captable-sandbox",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team-a",
            id: firstBody.model.id,
            expectedVersion: 1,
            name: "Resurrection Attempt",
          }),
        },
      ),
    );
    assert.equal(afterDeletePatch.status, 404);

    const eventsAfterDelete = await repo.listUsageEvents(
      "team-a",
      firstBody.model.id,
    );
    assert.equal(eventsAfterDelete.length, 0);
  });

  it("enforces 429 rate limit, 503 circuit breaker, and fail-closed EnvConfigError 500", async () => {
    // 429 Rate Limit
    const rateLimitedService = new CapTableSandboxService({
      repository: new InMemoryCapTableSandboxRepository(),
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.001),
    });
    const rlHandlers = createCapTableSandboxHandlers({
      service: rateLimitedService,
      authDeps: makeAuthDeps(),
    });
    const r1 = await rlHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/captable-sandbox?teamId=team-rl",
      ),
    );
    assert.equal(r1.status, 200);
    const r2 = await rlHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/captable-sandbox?teamId=team-rl",
      ),
    );
    assert.equal(r2.status, 429);

    // 503 Circuit Breaker
    const failingRepo = new InMemoryCapTableSandboxRepository();
    failingRepo.listModels = async () => {
      throw new Error("DB connection failed");
    };
    const cbService = new CapTableSandboxService({
      repository: failingRepo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
    });
    const cbHandlers = createCapTableSandboxHandlers({
      service: cbService,
      authDeps: makeAuthDeps(),
    });
    let lastStatus = 0;
    for (let i = 0; i < 6; i++) {
      const res = await cbHandlers.GET(
        new Request(
          "http://localhost/api/v2/docusend_papermaker/captable-sandbox?teamId=team-cb",
        ),
      );
      lastStatus = res.status;
    }
    assert.equal(lastStatus, 503);
    assert.equal(cbService.isTenantDegraded("team-cb"), true);

    // Fail-closed EnvConfigError 500
    delete process.env.CAPTABLE_SANDBOX_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    const noSecretService = new CapTableSandboxService({
      repository: new InMemoryCapTableSandboxRepository(),
    });
    const noSecretHandlers = createCapTableSandboxHandlers({
      service: noSecretService,
      authDeps: makeAuthDeps(),
    });
    const envErrRes = await noSecretHandlers.POST(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/captable-sandbox",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "ik-env",
          },
          body: JSON.stringify({
            teamId: "team-env",
            dataroomId: "dr-1",
            name: "Missing Secret",
            preMoneyValuationUsd: 10_000_000,
            newInvestmentUsd: 2_000_000,
            optionPoolPct: 10,
          }),
        },
      ),
    );
    assert.equal(envErrRes.status, 500);
    const envBody = await envErrRes.json();
    assert.equal(envBody.error, new EnvConfigError("x").code);
  });
});
