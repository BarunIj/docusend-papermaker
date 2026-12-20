import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createLpBatchRoomsHandlers } from "@/app/api/v2/docusend_papermaker/lp-batch-rooms/handlers";
import {
  computeManifestChecksum,
  EnvConfigError,
  InMemoryLpBatchRoomsRepository,
  LpBatchRoomError,
  LpBatchRoomsService,
  MAX_LP_FANOUT_COUNT,
  PrismaLpBatchRoomsRepository,
  resolveSigningSecret,
  type LpAllocationInput,
  type PrismaLpBatchRoomsClient,
} from "../index";

const TEST_SECRET = "test-lp-batch-rooms-signing-secret-32bytes!";
const TEST_ENV = { LP_BATCH_ROOMS_SECRET: TEST_SECRET };

function sha(seed: string): string {
  return createHash("sha256").update(seed).digest("hex");
}

function makeAllocations(count: number, prefix = "lp"): LpAllocationInput[] {
  return Array.from({ length: count }, (_, i) => ({
    lpId: `${prefix}-${i + 1}`,
    lpName: `Limited Partner ${i + 1}`,
    lpEmail: `${prefix}${i + 1}@example.com`,
    attachmentFileName: `k1-${prefix}-${i + 1}.pdf`,
    attachmentSha256: sha(`${prefix}-attachment-${i + 1}`),
    k1FormRef: `K1-2026-${i + 1}`,
    commitmentAmountUsd: 1_000_000 + i * 50_000,
  }));
}

function makeMockAuthDeps(options?: {
  sessionUserId?: string | null;
  role?: string;
  tokenTeamId?: string;
}) {
  return {
    getSessionUserId: async () =>
      options?.sessionUserId === undefined ? "user_1" : options.sessionUserId,
    findRestrictedToken: async () =>
      options?.tokenTeamId
        ? {
            teamId: options.tokenTeamId,
            userId: "user_tok",
            subjectType: "TEAM",
            mode: "READ_WRITE",
            expires: new Date(Date.now() + 60_000),
          }
        : null,
    findUserTeamMembership: async () => ({
      role: options?.role ?? "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
  };
}

describe("R35-F76: LP Quarterly Reporting & Batch Room Generator", () => {
  it("delegates PrismaLpBatchRoomsRepository calls directly to prisma.lpBatchRoomRun and lpBatchRoomUsageEvent", async () => {
    const calls: string[] = [];
    const now = new Date();
    const fakeRun = {
      id: "run_prisma_1",
      teamId: "team_a",
      fundName: "Fund I",
      quarterLabel: "2026-Q4",
      status: "DRY_RUN",
      manifestChecksumHex: sha("manifest"),
      lpCount: 1,
      dryRunVerified: false,
      lpAllocationsJson: [],
      coverNotesJson: [],
      committedAt: null,
      idempotencyKey: "idem-1",
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const fakeEvent = {
      id: "evt_prisma_1",
      teamId: "team_a",
      runId: "run_prisma_1",
      actorId: "user_1",
      eventType: "DRY_RUN_CREATED",
      units: 1,
      idempotencyKey: "idem-evt-1",
      eventHash: sha("evt"),
      metadataJson: {},
      createdAt: now,
    };

    const fakePrisma: PrismaLpBatchRoomsClient = {
      lpBatchRoomRun: {
        create: async () => {
          calls.push("run.create");
          return fakeRun;
        },
        findFirst: async () => {
          calls.push("run.findFirst");
          return fakeRun;
        },
        findMany: async () => {
          calls.push("run.findMany");
          return [fakeRun];
        },
        updateMany: async () => {
          calls.push("run.updateMany");
          return { count: 1 };
        },
        deleteMany: async () => {
          calls.push("run.deleteMany");
          return { count: 1 };
        },
      },
      lpBatchRoomUsageEvent: {
        create: async () => {
          calls.push("event.create");
          return fakeEvent;
        },
        findFirst: async () => {
          calls.push("event.findFirst");
          return null;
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

    const repo = new PrismaLpBatchRoomsRepository(fakePrisma);
    const created = await repo.createRun({
      teamId: "team_a",
      fundName: "Fund I",
      quarterLabel: "2026-Q4",
      status: "DRY_RUN",
      manifestChecksumHex: sha("manifest"),
      lpCount: 1,
      dryRunVerified: false,
      lpAllocationsJson: [],
      coverNotesJson: [],
      idempotencyKey: "idem-1",
    });
    assert.equal(created.id, "run_prisma_1");
    await repo.findRunById("team_a", "run_prisma_1");
    await repo.listRuns({ teamId: "team_a" });
    await repo.updateRunWithVersion("team_a", "run_prisma_1", 1, {
      status: "VERIFIED",
      dryRunVerified: true,
    });
    await repo.appendUsageEvent({
      teamId: "team_a",
      runId: "run_prisma_1",
      actorId: "user_1",
      eventType: "DRY_RUN_CREATED",
      units: 1,
      idempotencyKey: "idem-evt-1",
      eventHash: sha("evt"),
      metadataJson: {},
    });
    await repo.listUsageEvents("team_a", "run_prisma_1");
    const deleted = await repo.deleteRunCascade("team_a", "run_prisma_1");
    assert.equal(deleted, true);

    assert.deepEqual(calls, [
      "run.create",
      "run.findFirst",
      "run.findMany",
      "run.updateMany",
      "run.findFirst",
      "event.findFirst",
      "event.create",
      "event.findMany",
      "run.findFirst",
      "event.deleteMany",
      "run.deleteMany",
    ]);
  });

  it("fails closed with 500 EnvConfigError when no signing secret is configured", async () => {
    assert.throws(
      () => resolveSigningSecret(["LP_BATCH_ROOMS_SECRET"], {}),
      (err: unknown) => err instanceof EnvConfigError && err.httpStatus === 500,
    );

    const repo = new InMemoryLpBatchRoomsRepository();
    const service = new LpBatchRoomsService({
      repository: repo,
      env: {},
      secretEnvKeys: ["LP_BATCH_ROOMS_SECRET"],
    });
    const handlers = createLpBatchRoomsHandlers({
      service,
      authDeps: makeMockAuthDeps(),
    });

    const res = await handlers.POST(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            fundName: "Fund Secretless",
            quarterLabel: "2026-Q4",
            allocations: makeAllocations(1),
          }),
        },
      ),
    );
    assert.equal(res.status, 500);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, "ENV_CONFIG_ERROR");
  });

  it("enforces real auth (401 unauthenticated, 403 spoofed header / cross-tenant / role)", async () => {
    const service = new LpBatchRoomsService({
      repository: new InMemoryLpBatchRoomsRepository(),
      env: TEST_ENV,
    });

    const unauthHandlers = createLpBatchRoomsHandlers({
      service,
      authDeps: makeMockAuthDeps({ sessionUserId: null }),
    });
    const res401 = await unauthHandlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms?teamId=team_a",
      ),
    );
    assert.equal(res401.status, 401);

    const spoofRes = await unauthHandlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms?teamId=team_a",
        { headers: { "x-tenant-id": "team_b" } },
      ),
    );
    assert.equal(spoofRes.status, 403);

    const crossTenantHandlers = createLpBatchRoomsHandlers({
      service,
      authDeps: makeMockAuthDeps({ tokenTeamId: "team_b" }),
    });
    const resCross = await crossTenantHandlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms?teamId=team_a",
        { headers: { Authorization: "Bearer tok_wrong_tenant" } },
      ),
    );
    assert.equal(resCross.status, 403);

    const memberHandlers = createLpBatchRoomsHandlers({
      service,
      authDeps: makeMockAuthDeps({ role: "MEMBER" }),
    });
    const resRole = await memberHandlers.POST(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            fundName: "Fund RBAC",
            quarterLabel: "2026-Q4",
            allocations: makeAllocations(1),
          }),
        },
      ),
    );
    assert.equal(resRole.status, 403);
  });

  it("returns 400 on Zod validation errors", async () => {
    const service = new LpBatchRoomsService({
      repository: new InMemoryLpBatchRoomsRepository(),
      env: TEST_ENV,
    });
    const handlers = createLpBatchRoomsHandlers({
      service,
      authDeps: makeMockAuthDeps(),
    });

    const getRes = await handlers.GET(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms",
      ),
    );
    assert.equal(getRes.status, 400);

    const postRes = await handlers.POST(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            fundName: "Bad Fund",
            quarterLabel: "2026-Q4",
          }),
        },
      ),
    );
    assert.equal(postRes.status, 400);

    const patchRes = await handlers.PATCH(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "UNKNOWN_ACTION" }),
        },
      ),
    );
    assert.equal(patchRes.status, 400);
  });

  it("blocks unverified commit (409) and checksum-mismatched commit/verify (422), then succeeds on full dry-run -> verify -> commit flow", async () => {
    const repo = new InMemoryLpBatchRoomsRepository();
    const service = new LpBatchRoomsService({
      repository: repo,
      env: TEST_ENV,
    });
    const handlers = createLpBatchRoomsHandlers({
      service,
      authDeps: makeMockAuthDeps(),
    });

    const allocations = makeAllocations(2);
    const csv = [
      "lpId,lpName,lpEmail,attachmentFileName,attachmentSha256,k1FormRef",
      ...allocations.map(
        (a) =>
          `${a.lpId},${a.lpName},${a.lpEmail},${a.attachmentFileName},${a.attachmentSha256},${a.k1FormRef ?? ""}`,
      ),
    ].join("\n");

    const createRes = await handlers.POST(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "dry-run-q4-1",
          },
          body: JSON.stringify({
            teamId: "team_a",
            fundName: "Summit Fund IV",
            quarterLabel: "2026-Q4",
            csvPayload: csv,
          }),
        },
      ),
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdPayload = (await createRes.json()) as {
      run: {
        id: string;
        manifestChecksumHex: string;
        version: number;
        coverNotesJson: Array<{ sourceRef: string }>;
      };
    };
    const runId = createdPayload.run.id;
    const expectedChecksum = computeManifestChecksum(allocations);
    assert.equal(createdPayload.run.manifestChecksumHex, expectedChecksum);
    assert.equal(createdPayload.run.coverNotesJson[0]?.sourceRef, "R38");

    // Idempotency-Key deduplication
    const dupRes = await handlers.POST(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "dry-run-q4-1",
          },
          body: JSON.stringify({
            teamId: "team_a",
            fundName: "Summit Fund IV",
            quarterLabel: "2026-Q4",
            csvPayload: csv,
          }),
        },
      ),
    );
    assert.equal(dupRes.status, 200);
    const dupBody = (await dupRes.json()) as {
      run: { id: string };
      deduplicated: boolean;
    };
    assert.equal(dupBody.deduplicated, true);
    assert.equal(dupBody.run.id, runId);

    // Block commit before VERIFY_DRY_RUN -> 409
    const unverifiedCommitRes = await handlers.PATCH(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "COMMIT_FANOUT",
            teamId: "team_a",
            runId,
            manifestChecksumHex: expectedChecksum,
            expectedVersion: 1,
          }),
        },
      ),
    );
    assert.equal(unverifiedCommitRes.status, 409);

    // Block VERIFY_DRY_RUN with mismatched checksum -> 422
    const badVerifyRes = await handlers.PATCH(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "VERIFY_DRY_RUN",
            teamId: "team_a",
            runId,
            manifestChecksumHex: sha("tampered-checksum"),
            expectedVersion: 1,
          }),
        },
      ),
    );
    assert.equal(badVerifyRes.status, 422);

    // Valid VERIFY_DRY_RUN
    const verifyRes = await handlers.PATCH(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "VERIFY_DRY_RUN",
            teamId: "team_a",
            runId,
            manifestChecksumHex: expectedChecksum,
            expectedVersion: 1,
          }),
        },
      ),
    );
    assert.equal(verifyRes.status, 200);

    // Stale optimistic lock version -> 409
    const staleLockRes = await handlers.PATCH(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "COMMIT_FANOUT",
            teamId: "team_a",
            runId,
            manifestChecksumHex: expectedChecksum,
            expectedVersion: 1,
          }),
        },
      ),
    );
    assert.equal(staleLockRes.status, 409);

    // Valid COMMIT_FANOUT
    const commitRes = await handlers.PATCH(
      new Request(
        "https://example.test/api/v2/docusend_papermaker/lp-batch-rooms",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "COMMIT_FANOUT",
            teamId: "team_a",
            runId,
            manifestChecksumHex: expectedChecksum,
            expectedVersion: 2,
          }),
        },
      ),
    );
    assert.equal(commitRes.status, 200);
    const commitBody = (await commitRes.json()) as {
      run: { status: string; version: number };
      rooms: Array<{ watermarkText: string; aclPermissions: string[] }>;
    };
    assert.equal(commitBody.run.status, "COMMITTED");
    assert.equal(commitBody.run.version, 3);
    assert.equal(commitBody.rooms.length, 2);
    assert.match(commitBody.rooms[0].watermarkText, /WMK:[a-f0-9]{12}/);
    assert.ok(
      commitBody.rooms[0].aclPermissions.includes("DOWNLOAD_WATERMARKED"),
    );

    // Usage ledger recorded 3 immutable events
    const ledger = await repo.listUsageEvents("team_a", runId);
    assert.equal(ledger.length, 3);

    // Cascading delete prevents resurrection
    const delRes = await handlers.DELETE(
      new Request(
        `https://example.test/api/v2/docusend_papermaker/lp-batch-rooms?teamId=team_a&runId=${runId}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(delRes.status, 200);

    const getAfterDel = await handlers.GET(
      new Request(
        `https://example.test/api/v2/docusend_papermaker/lp-batch-rooms?teamId=team_a&runId=${runId}`,
      ),
    );
    assert.equal(getAfterDel.status, 404);
    assert.equal((await repo.listUsageEvents("team_a", runId)).length, 0);
  });

  it("rejects duplicate LP email/attachment SHA-256 (422) and enforces 500-room cap", async () => {
    const service = new LpBatchRoomsService({
      repository: new InMemoryLpBatchRoomsRepository(),
      env: TEST_ENV,
    });

    const dupEmail = makeAllocations(2);
    dupEmail[1].lpEmail = dupEmail[0].lpEmail;
    await assert.rejects(
      () =>
        service.createDryRun({
          teamId: "team_a",
          actorId: "u1",
          fundName: "Dup Email Fund",
          quarterLabel: "2026-Q4",
          allocations: dupEmail,
        }),
      (err: unknown) =>
        err instanceof LpBatchRoomError &&
        err.httpStatus === 422 &&
        err.code === "DUPLICATE_LP_ALLOCATION",
    );

    const dupSha = makeAllocations(2);
    dupSha[1].attachmentSha256 = dupSha[0].attachmentSha256;
    await assert.rejects(
      () =>
        service.createDryRun({
          teamId: "team_a",
          actorId: "u1",
          fundName: "Dup SHA Fund",
          quarterLabel: "2026-Q4",
          allocations: dupSha,
        }),
      (err: unknown) =>
        err instanceof LpBatchRoomError &&
        err.httpStatus === 422 &&
        err.code === "DUPLICATE_LP_ALLOCATION",
    );

    await assert.rejects(
      () =>
        service.createDryRun({
          teamId: "team_a",
          actorId: "u1",
          fundName: "Oversized Fund",
          quarterLabel: "2026-Q4",
          allocations: makeAllocations(MAX_LP_FANOUT_COUNT + 1),
        }),
      (err: unknown) =>
        err instanceof LpBatchRoomError &&
        err.httpStatus === 422 &&
        err.code === "MAX_FANOUT_EXCEEDED",
    );
  });

  it("enforces per-tenant 429 rate limiting and 503 circuit breaker after 5 failures in 30s", async () => {
    const rateLimitedService = new LpBatchRoomsService({
      repository: new InMemoryLpBatchRoomsRepository(),
      env: TEST_ENV,
      rateLimit: { capacity: 1, refillPerSecond: 0.01 },
    });

    await rateLimitedService.listRuns({ teamId: "team_rl" });
    await assert.rejects(
      () => rateLimitedService.listRuns({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof LpBatchRoomError && err.httpStatus === 429,
    );

    // Other tenant is unaffected
    await rateLimitedService.listRuns({ teamId: "team_other" });

    // Circuit breaker: 5 failures / 30s opens circuit -> 503
    const baseRepo = new InMemoryLpBatchRoomsRepository();
    const failingRepo = Object.create(
      baseRepo,
    ) as InMemoryLpBatchRoomsRepository;
    failingRepo.listRuns = async () => {
      throw new Error("Simulated DB outage");
    };

    const cbService = new LpBatchRoomsService({
      repository: failingRepo,
      env: TEST_ENV,
      rateLimit: { capacity: 100, refillPerSecond: 10 },
      circuitBreaker: { failureThreshold: 5, windowMs: 30_000 },
    });

    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() => cbService.listRuns({ teamId: "team_cb" }));
    }

    assert.equal(cbService.getTenantHealth("team_cb").degraded, true);
    assert.equal(cbService.getTenantHealth("team_cb").circuitState, "OPEN");
    await assert.rejects(
      () => cbService.listRuns({ teamId: "team_cb" }),
      (err: unknown) =>
        err instanceof LpBatchRoomError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_BREAKER_OPEN",
    );
  });
});
