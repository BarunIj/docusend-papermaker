import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { createOnboardingTemplatesHandlers } from "@/app/api/v2/docusend_papermaker/onboarding-templates/handlers";
import type {
  AuthDependencies,
  AuthenticatedTeamContext,
} from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  EVENT_TYPE,
  FEATURE_ID,
  OnboardingTemplatesError,
  OnboardingTemplatesService,
  PrismaOnboardingTemplatesRepository,
  computeOnboardingAuditChecksum,
  resolveOnboardingSigningSecret,
  validateStateTransition,
  verifyOnboardingAuditChecksum,
  type CreateOnboardingProgressRepoInput,
  type ListOnboardingProgressRepoInput,
  type OnboardingProgressRecord,
  type OnboardingTemplatesRepository,
  type PrismaOnboardingProgressDelegate,
  type PrismaOnboardingProgressRow,
  type UpdateOnboardingProgressRepoInput,
} from "@/lib/onboarding-templates";

const TEST_SIGNING_SECRET = "test-signing-secret-r35-f19-64chars-0123456789";

function makeActor(
  overrides?: Partial<AuthenticatedTeamContext>,
): AuthenticatedTeamContext {
  return {
    userId: "user_alpha",
    teamId: "team_alpha",
    role: "ADMIN",
    authMethod: "session",
    ...overrides,
  };
}

function makeRecord(
  overrides?: Partial<OnboardingProgressRecord>,
): OnboardingProgressRecord {
  const now = new Date().toISOString();
  return {
    id: "onb_rec_1",
    teamId: "team_alpha",
    idempotencyKey: "idem-key-001",
    templateSlug: "fundraising-data-room",
    sourceSystem: "csv",
    currentStep: 1,
    totalSteps: 4,
    importedItems: 0,
    status: "DRAFT",
    version: 1,
    auditChecksum: "a".repeat(64),
    payloadJson: { source: "unit-test" },
    createdByUserId: "user_alpha",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

class TestStubRepository implements OnboardingTemplatesRepository {
  public records = new Map<string, OnboardingProgressRecord>();
  public failNextCount = 0;
  private seq = 0;

  private maybeFail(): void {
    if (this.failNextCount > 0) {
      this.failNextCount -= 1;
      throw new Error("Simulated database connection failure");
    }
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<OnboardingProgressRecord | null> {
    this.maybeFail();
    const rec = this.records.get(id);
    if (!rec || rec.teamId !== teamId) return null;
    return { ...rec };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<OnboardingProgressRecord | null> {
    this.maybeFail();
    for (const rec of this.records.values()) {
      if (rec.teamId === teamId && rec.idempotencyKey === idempotencyKey) {
        return { ...rec };
      }
    }
    return null;
  }

  async list(
    params: ListOnboardingProgressRepoInput,
  ): Promise<{ items: OnboardingProgressRecord[]; total: number }> {
    this.maybeFail();
    const filtered = Array.from(this.records.values()).filter((rec) => {
      if (rec.teamId !== params.teamId) return false;
      if (params.templateSlug && rec.templateSlug !== params.templateSlug) {
        return false;
      }
      if (params.status && rec.status !== params.status) return false;
      if (params.sourceSystem && rec.sourceSystem !== params.sourceSystem) {
        return false;
      }
      return true;
    });
    const sliced = filtered.slice(params.offset, params.offset + params.limit);
    return { items: sliced, total: filtered.length };
  }

  async create(
    data: CreateOnboardingProgressRepoInput,
  ): Promise<OnboardingProgressRecord> {
    this.maybeFail();
    this.seq += 1;
    const now = new Date().toISOString();
    const record: OnboardingProgressRecord = {
      id: `onb_${this.seq}`,
      ...data,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record };
  }

  async updateOptimistic(
    params: UpdateOnboardingProgressRepoInput,
  ): Promise<OnboardingProgressRecord | null> {
    this.maybeFail();
    const existing = this.records.get(params.id);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: OnboardingProgressRecord = {
      ...existing,
      sourceSystem: params.sourceSystem,
      currentStep: params.currentStep,
      importedItems: params.importedItems,
      status: params.status,
      version: params.nextVersion,
      auditChecksum: params.auditChecksum,
      payloadJson: params.payloadJson,
      updatedAt: new Date().toISOString(),
    };
    this.records.set(updated.id, updated);
    return { ...updated };
  }

  async delete(params: {
    teamId: string;
    id: string;
    expectedVersion?: number;
  }): Promise<boolean> {
    this.maybeFail();
    const existing = this.records.get(params.id);
    if (!existing || existing.teamId !== params.teamId) return false;
    if (
      params.expectedVersion !== undefined &&
      existing.version !== params.expectedVersion
    ) {
      return false;
    }
    this.records.delete(params.id);
    return true;
  }
}

describe("R35-F19 Crypto (HMAC-SHA256)", () => {
  it("throws EnvConfigError when signing secret env vars are missing or too short", () => {
    const saved = {
      ONBOARDING_TEMPLATES_SIGNING_SECRET:
        process.env.ONBOARDING_TEMPLATES_SIGNING_SECRET,
      DOCUSEND_SIGNING_SECRET: process.env.DOCUSEND_SIGNING_SECRET,
      NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    };
    try {
      delete process.env.ONBOARDING_TEMPLATES_SIGNING_SECRET;
      delete process.env.DOCUSEND_SIGNING_SECRET;
      process.env.NEXTAUTH_SECRET = "too-short";

      assert.throws(() => resolveOnboardingSigningSecret(), EnvConfigError);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("computes deterministic 64-char HMAC-SHA256 checksums regardless of payload key order and verifies integrity", () => {
    const baseInput = {
      teamId: "team_alpha",
      idempotencyKey: "idem-crypto-1",
      templateSlug: "fundraising-data-room",
      sourceSystem: "csv",
      currentStep: 1,
      totalSteps: 4,
      importedItems: 10,
      status: "DRAFT" as const,
      version: 1,
      createdByUserId: "user_alpha",
    };

    const hexA = computeOnboardingAuditChecksum(
      {
        ...baseInput,
        payloadJson: { b: 2, a: 1, nested: { y: true, x: "ok" } },
      },
      TEST_SIGNING_SECRET,
    );
    const hexB = computeOnboardingAuditChecksum(
      {
        ...baseInput,
        payloadJson: { nested: { x: "ok", y: true }, a: 1, b: 2 },
      },
      TEST_SIGNING_SECRET,
    );

    assert.equal(hexA.length, 64);
    assert.match(hexA, /^[0-9a-f]{64}$/);
    assert.equal(hexA, hexB);
    assert.equal(
      verifyOnboardingAuditChecksum(
        {
          ...baseInput,
          payloadJson: { a: 1, b: 2, nested: { x: "ok", y: true } },
        },
        hexA,
        TEST_SIGNING_SECRET,
      ),
      true,
    );
    assert.equal(
      verifyOnboardingAuditChecksum(
        { ...baseInput, importedItems: 11, payloadJson: { a: 1, b: 2 } },
        hexA,
        TEST_SIGNING_SECRET,
      ),
      false,
    );
  });
});

describe("R35-F19 Progressive Disclosure State Machine", () => {
  it("allows valid progressive transitions DRAFT -> IMPORTING -> COMPLETED and DEGRADED -> recover", () => {
    const draft = makeRecord({
      currentStep: 1,
      totalSteps: 3,
      status: "DRAFT",
    });
    const step2 = validateStateTransition(draft, {
      id: draft.id,
      teamId: draft.teamId,
      expectedVersion: 1,
      action: "advance",
    });
    assert.equal(step2.nextStep, 2);
    assert.equal(step2.nextStatus, "IMPORTING");
    assert.equal(step2.eventAction, "advanced");

    const importing = makeRecord({
      currentStep: 2,
      totalSteps: 3,
      status: "IMPORTING",
    });
    const step3 = validateStateTransition(importing, {
      id: importing.id,
      teamId: importing.teamId,
      expectedVersion: 2,
      action: "advance",
    });
    assert.equal(step3.nextStep, 3);
    assert.equal(step3.nextStatus, "COMPLETED");

    const degraded = validateStateTransition(importing, {
      id: importing.id,
      teamId: importing.teamId,
      expectedVersion: 2,
      action: "mark_degraded",
    });
    assert.equal(degraded.nextStatus, "DEGRADED");

    const recovered = validateStateTransition(
      makeRecord({ currentStep: 2, totalSteps: 3, status: "DEGRADED" }),
      {
        id: importing.id,
        teamId: importing.teamId,
        expectedVersion: 3,
        action: "recover",
      },
    );
    assert.equal(recovered.nextStatus, "IMPORTING");
    assert.equal(recovered.eventAction, "recovered");
  });

  it("rejects invalid transitions (step skipping, early completion, advancing completed or degraded)", () => {
    const draft = makeRecord({
      currentStep: 1,
      totalSteps: 4,
      status: "DRAFT",
    });

    assert.throws(
      () =>
        validateStateTransition(draft, {
          id: draft.id,
          teamId: draft.teamId,
          expectedVersion: 1,
          currentStep: 3,
        }),
      (err: unknown) =>
        err instanceof OnboardingTemplatesError &&
        err.httpStatus === 422 &&
        err.code === "INVALID_STEP_TRANSITION",
    );

    assert.throws(
      () =>
        validateStateTransition(draft, {
          id: draft.id,
          teamId: draft.teamId,
          expectedVersion: 1,
          status: "COMPLETED",
        }),
      (err: unknown) =>
        err instanceof OnboardingTemplatesError &&
        err.httpStatus === 422 &&
        err.code === "INCOMPLETE_STEPS",
    );

    const completed = makeRecord({
      currentStep: 4,
      totalSteps: 4,
      status: "COMPLETED",
    });
    assert.throws(
      () =>
        validateStateTransition(completed, {
          id: completed.id,
          teamId: completed.teamId,
          expectedVersion: 4,
          action: "advance",
        }),
      (err: unknown) =>
        err instanceof OnboardingTemplatesError && err.httpStatus === 422,
    );

    const degraded = makeRecord({
      currentStep: 2,
      totalSteps: 4,
      status: "DEGRADED",
    });
    assert.throws(
      () =>
        validateStateTransition(degraded, {
          id: degraded.id,
          teamId: degraded.teamId,
          expectedVersion: 2,
          action: "advance",
        }),
      (err: unknown) =>
        err instanceof OnboardingTemplatesError &&
        err.httpStatus === 422 &&
        err.code === "DEGRADED_RECOVERY_REQUIRED",
    );
  });
});

describe("R35-F19 Service Resilience, Isolation, Idempotency & Locking", () => {
  let repo: TestStubRepository;
  let service: OnboardingTemplatesService;
  let nowMs: number;

  beforeEach(() => {
    repo = new TestStubRepository();
    nowMs = 1_700_000_000_000;
    service = new OnboardingTemplatesService(repo, {
      signingSecret: TEST_SIGNING_SECRET,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(10, 1),
      now: () => nowMs,
    });
  });

  it("creates record with CloudEvents 1.0 envelope and deduplicates by idempotencyKey", async () => {
    const actor = makeActor();
    const first = await service.create(actor, {
      teamId: actor.teamId,
      idempotencyKey: "idem-dedup-1",
      templateSlug: "fundraising-data-room",
      sourceSystem: "google_drive",
      totalSteps: 4,
      importedItems: 12,
    });

    assert.equal(first.idempotentReplay, false);
    assert.equal(first.record.version, 1);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, EVENT_TYPE);
    assert.equal(first.event.data.featureId, FEATURE_ID);

    const replay = await service.create(actor, {
      teamId: actor.teamId,
      idempotencyKey: "idem-dedup-1",
      templateSlug: "fundraising-data-room",
      sourceSystem: "google_drive",
    });

    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, first.record.id);
    assert.equal(repo.records.size, 1);
  });

  it("enforces tenant isolation (403) and optimistic locking (409)", async () => {
    const actor = makeActor({ teamId: "team_alpha" });

    await assert.rejects(
      () =>
        service.list(actor, {
          teamId: "team_beta",
        }),
      (err: unknown) =>
        err instanceof OnboardingTemplatesError &&
        err.httpStatus === 403 &&
        err.code === "TENANT_MISMATCH",
    );

    const created = await service.create(actor, {
      teamId: actor.teamId,
      idempotencyKey: "idem-lock-1",
      templateSlug: "nda-quick-start",
      totalSteps: 3,
    });

    const advanced = await service.patch(actor, {
      id: created.record.id,
      teamId: actor.teamId,
      expectedVersion: 1,
      action: "advance",
    });
    assert.equal(advanced.record.version, 2);
    assert.equal(advanced.record.currentStep, 2);

    await assert.rejects(
      () =>
        service.patch(actor, {
          id: created.record.id,
          teamId: actor.teamId,
          expectedVersion: 1,
          action: "advance",
        }),
      (err: unknown) =>
        err instanceof OnboardingTemplatesError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );
  });

  it("enforces token-bucket rate limiting (429)", async () => {
    const limitedService = new OnboardingTemplatesService(repo, {
      signingSecret: TEST_SIGNING_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(2, 1),
      now: () => nowMs,
    });
    const actor = makeActor();

    await limitedService.list(actor, { teamId: actor.teamId });
    await limitedService.list(actor, { teamId: actor.teamId });

    await assert.rejects(
      () => limitedService.list(actor, { teamId: actor.teamId }),
      (err: unknown) =>
        err instanceof OnboardingTemplatesError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMITED" &&
        (err.retryAfterSec ?? 0) >= 1,
    );
  });

  it("opens sliding-window circuit breaker after 5 failures within 30s and returns degraded list", async () => {
    const cbService = new OnboardingTemplatesService(repo, {
      signingSecret: TEST_SIGNING_SECRET,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      now: () => nowMs,
    });
    const actor = makeActor();
    repo.failNextCount = 5;

    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(
        () => cbService.list(actor, { teamId: actor.teamId }),
        (err: unknown) =>
          err instanceof OnboardingTemplatesError && err.httpStatus === 503,
      );
      nowMs += 1_000;
    }

    const degradedList = await cbService.list(actor, { teamId: actor.teamId });
    assert.equal(degradedList.degraded, true);
    assert.equal(degradedList.items.length, 0);

    await assert.rejects(
      () =>
        cbService.create(actor, {
          teamId: actor.teamId,
          idempotencyKey: "idem-cb-blocked",
          templateSlug: "sales-proposal-kit",
        }),
      (err: unknown) =>
        err instanceof OnboardingTemplatesError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_OPEN",
    );
  });
});

describe("R35-F19 PrismaOnboardingTemplatesRepository Adapter", () => {
  it("delegates CRUD and optimistic locking queries to Prisma delegate", async () => {
    const calls: string[] = [];
    const now = new Date();
    const storedRow: PrismaOnboardingProgressRow = {
      id: "prisma_rec_1",
      teamId: "team_prisma",
      idempotencyKey: "idem-prisma-1",
      templateSlug: "client-onboarding-bundle",
      sourceSystem: "notion",
      currentStep: 1,
      totalSteps: 4,
      importedItems: 5,
      status: "DRAFT",
      version: 1,
      auditChecksum: "b".repeat(64),
      payloadJson: { workspace: "acme" },
      createdByUserId: "user_prisma",
      createdAt: now,
      updatedAt: now,
    };

    let updateCountToReturn = 1;

    const mockDelegate: PrismaOnboardingProgressDelegate = {
      async findFirst(args) {
        calls.push(`findFirst:${JSON.stringify(args.where)}`);
        return storedRow;
      },
      async findUnique(args) {
        calls.push(`findUnique:${JSON.stringify(args.where)}`);
        return storedRow;
      },
      async findMany(args) {
        calls.push(`findMany:${JSON.stringify(args.where)}`);
        return [storedRow];
      },
      async count() {
        calls.push("count");
        return 1;
      },
      async create(args) {
        calls.push(`create:${String(args.data.templateSlug)}`);
        return storedRow;
      },
      async updateMany(args) {
        calls.push(`updateMany:${JSON.stringify(args.where)}`);
        return { count: updateCountToReturn };
      },
      async deleteMany(args) {
        calls.push(`deleteMany:${JSON.stringify(args.where)}`);
        return { count: 1 };
      },
    };

    const prismaRepo = new PrismaOnboardingTemplatesRepository(mockDelegate);

    const created = await prismaRepo.create({
      teamId: "team_prisma",
      idempotencyKey: "idem-prisma-1",
      templateSlug: "client-onboarding-bundle",
      sourceSystem: "notion",
      currentStep: 1,
      totalSteps: 4,
      importedItems: 5,
      status: "DRAFT",
      version: 1,
      auditChecksum: "b".repeat(64),
      payloadJson: { workspace: "acme" },
      createdByUserId: "user_prisma",
    });
    assert.equal(created.id, "prisma_rec_1");

    const byIdem = await prismaRepo.findByIdempotencyKey(
      "team_prisma",
      "idem-prisma-1",
    );
    assert.equal(byIdem?.idempotencyKey, "idem-prisma-1");

    const listed = await prismaRepo.list({
      teamId: "team_prisma",
      limit: 10,
      offset: 0,
    });
    assert.equal(listed.total, 1);

    const updatedOk = await prismaRepo.updateOptimistic({
      id: "prisma_rec_1",
      teamId: "team_prisma",
      expectedVersion: 1,
      nextVersion: 2,
      sourceSystem: "notion",
      currentStep: 2,
      importedItems: 10,
      status: "IMPORTING",
      auditChecksum: "c".repeat(64),
      payloadJson: { workspace: "acme" },
    });
    assert.ok(updatedOk);

    updateCountToReturn = 0;
    const updatedConflict = await prismaRepo.updateOptimistic({
      id: "prisma_rec_1",
      teamId: "team_prisma",
      expectedVersion: 1,
      nextVersion: 2,
      sourceSystem: "notion",
      currentStep: 2,
      importedItems: 10,
      status: "IMPORTING",
      auditChecksum: "c".repeat(64),
      payloadJson: { workspace: "acme" },
    });
    assert.equal(updatedConflict, null);

    const deleted = await prismaRepo.delete({
      teamId: "team_prisma",
      id: "prisma_rec_1",
      expectedVersion: 2,
    });
    assert.equal(deleted, true);
    assert.ok(calls.some((c) => c.startsWith("findUnique:")));
    assert.ok(calls.some((c) => c.startsWith("updateMany:")));
    assert.ok(calls.some((c) => c.startsWith("deleteMany:")));
  });
});

describe("R35-F19 Route Handlers (200/201/400/401/403/409/429 + Cache-Control: no-store)", () => {
  function createTestSetup(options?: {
    role?: "ADMIN" | "MANAGER" | "MEMBER";
    sessionUserId?: string | null;
    rateLimitCapacity?: number;
  }) {
    const repo = new TestStubRepository();
    const service = new OnboardingTemplatesService(repo, {
      signingSecret: TEST_SIGNING_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(
        options?.rateLimitCapacity ?? 50,
        1,
      ),
    });

    const authDeps: AuthDependencies = {
      async getSessionUserId() {
        return options?.sessionUserId === undefined
          ? "user_alpha"
          : options.sessionUserId;
      },
      async findRestrictedToken() {
        return null;
      },
      async findUserTeamMembership() {
        return {
          role: options?.role ?? "ADMIN",
          status: "ACTIVE",
          blockedAt: null,
        };
      },
    };

    const handlers = createOnboardingTemplatesHandlers({
      service,
      authDeps,
    });

    return { handlers, repo, service };
  }

  it("handles POST 201, replay 200, GET 200, PATCH 200, conflict 409, and DELETE 200 with Cache-Control: no-store", async () => {
    const { handlers } = createTestSetup({ role: "ADMIN" });

    const createReq = new Request(
      "https://app.test/api/v2/docusend_papermaker/onboarding-templates",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          idempotencyKey: "route-idem-001",
          templateSlug: "fundraising-data-room",
          sourceSystem: "csv",
          totalSteps: 4,
        }),
      },
    );
    const createRes = await handlers.POST(createReq);
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createBody = (await createRes.json()) as {
      record: OnboardingProgressRecord;
      idempotentReplay: boolean;
    };
    assert.equal(createBody.idempotentReplay, false);

    const replayRes = await handlers.POST(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/onboarding-templates",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_alpha",
            idempotencyKey: "route-idem-001",
            templateSlug: "fundraising-data-room",
            sourceSystem: "csv",
            totalSteps: 4,
          }),
        },
      ),
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.headers.get("cache-control"), "no-store");

    const listRes = await handlers.GET(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/onboarding-templates?teamId=team_alpha",
      ),
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    const patchRes = await handlers.PATCH(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/onboarding-templates",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: createBody.record.id,
            teamId: "team_alpha",
            expectedVersion: 1,
            action: "advance",
            importedItems: 10,
          }),
        },
      ),
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    const conflictRes = await handlers.PATCH(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/onboarding-templates",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: createBody.record.id,
            teamId: "team_alpha",
            expectedVersion: 1,
            action: "advance",
          }),
        },
      ),
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    const deleteRes = await handlers.DELETE(
      new Request(
        `https://app.test/api/v2/docusend_papermaker/onboarding-templates?teamId=team_alpha&id=${createBody.record.id}&expectedVersion=2`,
        { method: "DELETE" },
      ),
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });

  it("returns 400 on invalid JSON / schema, 401 unauthenticated, 403 spoofed header & insufficient role, and 429 rate limited", async () => {
    const { handlers } = createTestSetup({ role: "ADMIN" });

    const badJsonRes = await handlers.POST(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/onboarding-templates",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{not-json",
        },
      ),
    );
    assert.equal(badJsonRes.status, 400);
    assert.equal(badJsonRes.headers.get("cache-control"), "no-store");

    const badSchemaRes = await handlers.POST(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/onboarding-templates",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_alpha",
            idempotencyKey: "ab",
            templateSlug: "INVALID SLUG!",
          }),
        },
      ),
    );
    assert.equal(badSchemaRes.status, 400);
    assert.equal(badSchemaRes.headers.get("cache-control"), "no-store");

    const unauthSetup = createTestSetup({ sessionUserId: null });
    const unauthRes = await unauthSetup.handlers.GET(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/onboarding-templates?teamId=team_alpha",
      ),
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    const spoofRes = await handlers.GET(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/onboarding-templates?teamId=team_alpha",
        {
          headers: { "x-tenant-id": "team_evil" },
        },
      ),
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    const memberSetup = createTestSetup({ role: "MEMBER" });
    const forbiddenDeleteRes = await memberSetup.handlers.DELETE(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/onboarding-templates?teamId=team_alpha&id=onb_1",
        { method: "DELETE" },
      ),
    );
    assert.equal(forbiddenDeleteRes.status, 403);
    assert.equal(forbiddenDeleteRes.headers.get("cache-control"), "no-store");

    const limitedSetup = createTestSetup({ rateLimitCapacity: 1 });
    const okRes = await limitedSetup.handlers.GET(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/onboarding-templates?teamId=team_alpha",
      ),
    );
    assert.equal(okRes.status, 200);

    const rateLimitedRes = await limitedSetup.handlers.GET(
      new Request(
        "https://app.test/api/v2/docusend_papermaker/onboarding-templates?teamId=team_alpha",
      ),
    );
    assert.equal(rateLimitedRes.status, 429);
    assert.equal(rateLimitedRes.headers.get("cache-control"), "no-store");
    assert.ok(Number(rateLimitedRes.headers.get("retry-after")) >= 1);
  });
});
