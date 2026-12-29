import { describe, it } from "node:test";
import assert from "node:assert/strict";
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
  computeArtifactSha256,
  computeAuditChecksum,
  InMemoryPdfExportRepository,
  PDF_EXPORT_EVENT_TYPE,
  PDF_EXPORT_FEATURE_ID,
  PdfExportService,
  PdfExportServiceError,
  PrismaPdfExportRepository,
  resolvePdfExportSigningSecret,
  serializeTemplateAst,
  verifyAuditChecksum,
  type CreateExportJobInput,
  type PdfTemplateAst,
  type PrismaClientLike,
} from "@/lib/pdf-export";
import { createPdfExportHandlers } from "@/app/api/v2/docusend_papermaker/pdf-export/handlers";

const TEST_SIGNING_SECRET = "test-r35-f24-signing-secret-32chars!";

function makeActor(
  overrides: Partial<AuthenticatedTeamContext> = {},
): AuthenticatedTeamContext {
  return {
    userId: "user_admin_1",
    teamId: "team_alpha",
    role: "ADMIN",
    authMethod: "session",
    ...overrides,
  };
}

function makeCreateInput(
  overrides: Partial<CreateExportJobInput> = {},
): CreateExportJobInput {
  return {
    teamId: "team_alpha",
    idempotencyKey: "idem-key-0001",
    documentId: "doc_q4_report",
    templateKey: "branded-executive-v1",
    format: "PDF_A",
    locale: "en-US",
    pageSize: "A4",
    orientation: "portrait",
    brand: {
      brandName: "Signet Corp",
      primaryColor: "#111827",
      accentColor: "#2563EB",
      fontFamily: "Inter",
      footerText: "Confidential",
    },
    blocks: [
      {
        id: "blk-1",
        kind: "heading",
        content: "Q4 Board Report",
        style: { weight: 700, align: "left" },
      },
      {
        id: "blk-2",
        kind: "paragraph",
        content: "Deterministic PDF/A export verification.",
      },
    ],
    metadata: { quarter: "Q4", fiscalYear: 2026 },
    ...overrides,
  };
}

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_admin_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_userId: string, _teamId: string) => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F24 deterministic AST SHA-256 & HMAC-SHA256 crypto", () => {
  it("produces identical SHA-256 digests regardless of object key insertion order", () => {
    const astA: PdfTemplateAst = {
      schemaVersion: "1.0",
      featureId: PDF_EXPORT_FEATURE_ID,
      documentId: "doc_1",
      templateKey: "exec-v1",
      format: "PDF_A",
      locale: "en-US",
      pageSize: "A4",
      orientation: "portrait",
      brand: {
        primaryColor: "#111827",
        accentColor: "#2563EB",
        fontFamily: "Inter",
        brandName: "Acme",
      },
      blocks: [
        {
          id: "b1",
          kind: "heading",
          content: "Hello",
          style: { zIndex: 1, align: "left" },
        },
      ],
      metadata: { b: 2, a: 1 },
    };

    const astB: PdfTemplateAst = {
      metadata: { a: 1, b: 2 },
      blocks: [
        {
          style: { align: "left", zIndex: 1 },
          content: "Hello",
          kind: "heading",
          id: "b1",
        },
      ],
      brand: {
        brandName: "Acme",
        fontFamily: "Inter",
        accentColor: "#2563EB",
        primaryColor: "#111827",
      },
      orientation: "portrait",
      pageSize: "A4",
      locale: "en-US",
      format: "PDF_A",
      templateKey: "exec-v1",
      documentId: "doc_1",
      featureId: PDF_EXPORT_FEATURE_ID,
      schemaVersion: "1.0",
    };

    assert.equal(serializeTemplateAst(astA), serializeTemplateAst(astB));
    const digestA = computeArtifactSha256(astA);
    const digestB = computeArtifactSha256(astB);
    assert.equal(digestA, digestB);
    assert.match(digestA, /^[0-9a-f]{64}$/);

    const astC: PdfTemplateAst = {
      ...astA,
      blocks: [{ id: "b1", kind: "heading", content: "Changed" }],
    };
    assert.notEqual(digestA, computeArtifactSha256(astC));
  });

  it("computes and verifies HMAC-SHA256 audit checksums and rejects missing secrets", () => {
    const payload = {
      teamId: "team_alpha",
      idempotencyKey: "idem-100",
      documentId: "doc_1",
      templateKey: "exec-v1",
      format: "PDF_A",
      artifactSha256: "a".repeat(64),
      status: "COMPLETED",
      version: 1,
    };

    const checksum = computeAuditChecksum(payload, TEST_SIGNING_SECRET);
    assert.match(checksum, /^[0-9a-f]{64}$/);
    assert.equal(
      verifyAuditChecksum(payload, checksum, TEST_SIGNING_SECRET),
      true,
    );
    assert.equal(
      verifyAuditChecksum(
        { ...payload, version: 2 },
        checksum,
        TEST_SIGNING_SECRET,
      ),
      false,
    );

    assert.throws(
      () => resolvePdfExportSigningSecret(["NON_EXISTENT_ENV_VAR_R35_F24"]),
      (err: unknown) => err instanceof EnvConfigError && err.httpStatus === 500,
    );
  });
});

describe("R35-F24 PdfExportService resilience, isolation, idempotency, and optimistic locking", () => {
  it("enforces tenant isolation (403) when actor team differs from requested team", async () => {
    const service = new PdfExportService({
      repository: new InMemoryPdfExportRepository(),
      signingSecret: TEST_SIGNING_SECRET,
    });

    await assert.rejects(
      () =>
        service.createExportJob(
          makeActor({ teamId: "team_other" }),
          makeCreateInput({ teamId: "team_alpha" }),
        ),
      (err: unknown) =>
        err instanceof PdfExportServiceError &&
        err.httpStatus === 403 &&
        err.code === "TENANT_ISOLATION_VIOLATION",
    );
  });

  it("deduplicates repeated creates by [teamId, idempotencyKey] and emits CloudEvents 1.0", async () => {
    const service = new PdfExportService({
      repository: new InMemoryPdfExportRepository(),
      signingSecret: TEST_SIGNING_SECRET,
    });
    const actor = makeActor();
    const input = makeCreateInput({ idempotencyKey: "idem-dedup-01" });

    const first = await service.createExportJob(actor, input);
    assert.equal(first.deduplicated, false);
    assert.equal(first.degraded, false);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, PDF_EXPORT_EVENT_TYPE);
    assert.equal(first.event.data.action, "created");

    const second = await service.createExportJob(actor, input);
    assert.equal(second.deduplicated, true);
    assert.equal(second.job.id, first.job.id);
    assert.equal(second.job.artifactSha256, first.job.artifactSha256);
    assert.equal(second.event.data.action, "deduplicated");
  });

  it("enforces optimistic locking (409) on stale version updates", async () => {
    const service = new PdfExportService({
      repository: new InMemoryPdfExportRepository(),
      signingSecret: TEST_SIGNING_SECRET,
    });
    const actor = makeActor();
    const created = await service.createExportJob(
      actor,
      makeCreateInput({ idempotencyKey: "idem-lock-01", status: "QUEUED" }),
    );

    const updated = await service.updateExportJob(actor, {
      teamId: "team_alpha",
      id: created.job.id,
      expectedVersion: 1,
      status: "COMPLETED",
    });
    assert.equal(updated.job.version, 2);
    assert.equal(updated.job.status, "COMPLETED");

    await assert.rejects(
      () =>
        service.updateExportJob(actor, {
          teamId: "team_alpha",
          id: created.job.id,
          expectedVersion: 1,
          status: "FAILED",
        }),
      (err: unknown) =>
        err instanceof PdfExportServiceError &&
        err.httpStatus === 409 &&
        err.code === "OPTIMISTIC_LOCK_CONFLICT",
    );
  });

  it("enforces token-bucket rate limiting (429)", async () => {
    let nowMs = 1_700_000_000_000;
    const service = new PdfExportService({
      repository: new InMemoryPdfExportRepository(),
      rateLimiter: new TenantTokenBucketRateLimiter(2, 0.1),
      signingSecret: TEST_SIGNING_SECRET,
      now: () => nowMs,
    });
    const actor = makeActor();

    await service.listExportJobs(actor, { teamId: "team_alpha", limit: 10 });
    await service.listExportJobs(actor, { teamId: "team_alpha", limit: 10 });

    await assert.rejects(
      () => service.listExportJobs(actor, { teamId: "team_alpha", limit: 10 }),
      (err: unknown) =>
        err instanceof PdfExportServiceError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMITED" &&
        typeof err.retryAfterSec === "number" &&
        err.retryAfterSec >= 1,
    );
  });

  it("opens sliding-window circuit breaker after 5 failures within 30s and degrades gracefully", async () => {
    let nowMs = 1_700_000_000_000;
    const failingRepo = {
      findById: async () => {
        throw new Error("DB down");
      },
      findByIdempotencyKey: async () => {
        throw new Error("DB down");
      },
      listByTeam: async () => {
        throw new Error("DB down");
      },
      create: async () => {
        throw new Error("DB down");
      },
      updateWithOptimisticLock: async () => {
        throw new Error("DB down");
      },
      deleteById: async () => {
        throw new Error("DB down");
      },
    };

    const service = new PdfExportService({
      repository: failingRepo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(50, 10),
      signingSecret: TEST_SIGNING_SECRET,
      now: () => nowMs,
    });
    const actor = makeActor();

    for (let i = 0; i < 4; i++) {
      nowMs += 1_000;
      await assert.rejects(
        () =>
          service.listExportJobs(actor, { teamId: "team_alpha", limit: 10 }),
        (err: unknown) =>
          err instanceof PdfExportServiceError && err.httpStatus === 503,
      );
    }

    // 5th failure within 30s opens the circuit breaker and degrades list cleanly
    nowMs += 1_000;
    const degradedList = await service.listExportJobs(actor, {
      teamId: "team_alpha",
      limit: 10,
    });
    assert.equal(degradedList.degraded, true);
    assert.deepEqual(degradedList.items, []);

    // Creating while circuit is open returns a DEGRADED deterministic job
    const degradedCreate = await service.createExportJob(
      actor,
      makeCreateInput({ idempotencyKey: "idem-degraded-1" }),
    );
    assert.equal(degradedCreate.degraded, true);
    assert.equal(degradedCreate.job.status, "DEGRADED");
    assert.match(degradedCreate.job.artifactSha256, /^[0-9a-f]{64}$/);
    assert.equal(degradedCreate.event.data.action, "degraded");
  });
});

describe("R35-F24 PrismaPdfExportRepository with mock Prisma client", () => {
  it("scopes all Prisma delegate calls by teamId and increments version on optimistic lock update", async () => {
    const calls: Array<{ method: string; args: unknown }> = [];
    const baseRow = {
      id: "job_prisma_1",
      teamId: "team_alpha",
      idempotencyKey: "idem-prisma-1",
      documentId: "doc_1",
      templateKey: "exec-v1",
      format: "PDF_A",
      artifactSha256: "b".repeat(64),
      renderMs: 350,
      status: "QUEUED",
      version: 1,
      auditChecksum: "c".repeat(64),
      payloadJson: { ok: true },
      createdByUserId: "user_admin_1",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    };

    const mockPrisma: PrismaClientLike = {
      documentExportJob: {
        async findFirst(args) {
          calls.push({ method: "findFirst", args });
          return { ...baseRow, version: 2, status: "COMPLETED" };
        },
        async findUnique(args) {
          calls.push({ method: "findUnique", args });
          return baseRow;
        },
        async findMany(args) {
          calls.push({ method: "findMany", args });
          return [baseRow];
        },
        async create(args) {
          calls.push({ method: "create", args });
          return baseRow;
        },
        async updateMany(args) {
          calls.push({ method: "updateMany", args });
          return { count: 1 };
        },
        async deleteMany(args) {
          calls.push({ method: "deleteMany", args });
          return { count: 1 };
        },
      },
    };

    const repo = new PrismaPdfExportRepository(mockPrisma);

    const created = await repo.create({
      teamId: "team_alpha",
      idempotencyKey: "idem-prisma-1",
      documentId: "doc_1",
      templateKey: "exec-v1",
      format: "PDF_A",
      artifactSha256: "b".repeat(64),
      renderMs: 350,
      status: "QUEUED",
      version: 1,
      auditChecksum: "c".repeat(64),
      payloadJson: { ok: true },
      createdByUserId: "user_admin_1",
    });
    assert.equal(created.id, "job_prisma_1");

    const foundByKey = await repo.findByIdempotencyKey(
      "team_alpha",
      "idem-prisma-1",
    );
    assert.equal(foundByKey?.id, "job_prisma_1");

    const listed = await repo.listByTeam({ teamId: "team_alpha", limit: 10 });
    assert.equal(listed.length, 1);

    const updated = await repo.updateWithOptimisticLock({
      teamId: "team_alpha",
      id: "job_prisma_1",
      expectedVersion: 1,
      status: "COMPLETED",
      auditChecksum: "d".repeat(64),
      payloadJson: { ok: true },
    });
    assert.equal(updated?.version, 2);

    const deleted = await repo.deleteById("team_alpha", "job_prisma_1");
    assert.equal(deleted, true);

    const updateCall = calls.find((c) => c.method === "updateMany");
    assert.ok(updateCall);
    assert.deepEqual(
      (updateCall.args as { where: Record<string, unknown> }).where,
      { id: "job_prisma_1", teamId: "team_alpha", version: 1 },
    );
    assert.deepEqual(
      (updateCall.args as { data: Record<string, unknown> }).data.version,
      { increment: 1 },
    );

    const deleteCall = calls.find((c) => c.method === "deleteMany");
    assert.ok(deleteCall);
    assert.deepEqual(
      (deleteCall.args as { where: Record<string, unknown> }).where,
      { id: "job_prisma_1", teamId: "team_alpha" },
    );
  });
});

describe("R35-F24 route handlers (200/201/400/401/403/409 + Cache-Control: no-store)", () => {
  it("handles POST 201, idempotent POST 200, GET 200, PATCH 200/409, and DELETE 200", async () => {
    const service = new PdfExportService({
      repository: new InMemoryPdfExportRepository(),
      signingSecret: TEST_SIGNING_SECRET,
    });
    const handlers = createPdfExportHandlers({
      service,
      authDeps: makeAuthDeps(),
    });

    const postReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/pdf-export",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          makeCreateInput({ idempotencyKey: "idem-http-1" }),
        ),
      },
    );
    const postRes = await handlers.POST(postReq);
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const postBody = (await postRes.json()) as {
      featureId: string;
      job: { id: string; version: number; artifactSha256: string };
      deduplicated: boolean;
    };
    assert.equal(postBody.featureId, PDF_EXPORT_FEATURE_ID);
    assert.equal(postBody.deduplicated, false);
    assert.match(postBody.job.artifactSha256, /^[0-9a-f]{64}$/);

    // Idempotent replay returns 200
    const replayRes = await handlers.POST(
      new Request("http://localhost/api/v2/docusend_papermaker/pdf-export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          makeCreateInput({ idempotencyKey: "idem-http-1" }),
        ),
      }),
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.headers.get("cache-control"), "no-store");

    // GET list returns 200
    const getRes = await handlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/pdf-export?teamId=team_alpha",
      ),
    );
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");
    const getBody = (await getRes.json()) as {
      items: Array<{ id: string }>;
      total: number;
    };
    assert.equal(getBody.total, 1);
    assert.equal(getBody.items[0]?.id, postBody.job.id);

    // PATCH with valid expectedVersion returns 200
    const patchRes = await handlers.PATCH(
      new Request("http://localhost/api/v2/docusend_papermaker/pdf-export", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: postBody.job.id,
          expectedVersion: 1,
          status: "RENDERING",
        }),
      }),
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    // PATCH with stale expectedVersion returns 409
    const conflictRes = await handlers.PATCH(
      new Request("http://localhost/api/v2/docusend_papermaker/pdf-export", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_alpha",
          id: postBody.job.id,
          expectedVersion: 1,
          status: "FAILED",
        }),
      }),
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // DELETE returns 200
    const deleteRes = await handlers.DELETE(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/pdf-export?teamId=team_alpha&id=${encodeURIComponent(postBody.job.id)}`,
        { method: "DELETE" },
      ),
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });

  it("returns 400 on invalid JSON / missing teamId, 401 when unauthenticated, and 403 on spoofed headers or insufficient role", async () => {
    const service = new PdfExportService({
      repository: new InMemoryPdfExportRepository(),
      signingSecret: TEST_SIGNING_SECRET,
    });

    const authedHandlers = createPdfExportHandlers({
      service,
      authDeps: makeAuthDeps(),
    });

    // 400 invalid JSON
    const badJsonRes = await authedHandlers.POST(
      new Request("http://localhost/api/v2/docusend_papermaker/pdf-export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-json",
      }),
    );
    assert.equal(badJsonRes.status, 400);
    assert.equal(badJsonRes.headers.get("cache-control"), "no-store");

    // 400 missing teamId
    const missingTeamRes = await authedHandlers.GET(
      new Request("http://localhost/api/v2/docusend_papermaker/pdf-export"),
    );
    assert.equal(missingTeamRes.status, 400);
    assert.equal(missingTeamRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected by requireTeamAuth
    const spoofedRes = await authedHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/pdf-export?teamId=team_alpha",
        {
          headers: { "x-tenant-id": "team_alpha" },
        },
      ),
    );
    assert.equal(spoofedRes.status, 403);
    assert.equal(spoofedRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthHandlers = createPdfExportHandlers({
      service,
      authDeps: makeAuthDeps({
        getSessionUserId: async () => null,
      }),
    });
    const unauthRes = await unauthHandlers.GET(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/pdf-export?teamId=team_alpha",
      ),
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 insufficient role (MEMBER cannot DELETE)
    const memberHandlers = createPdfExportHandlers({
      service,
      authDeps: makeAuthDeps({
        findUserTeamMembership: async () => ({
          role: "MEMBER",
          status: "ACTIVE",
          blockedAt: null,
        }),
      }),
    });
    const forbiddenDeleteRes = await memberHandlers.DELETE(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/pdf-export?teamId=team_alpha&id=job_1",
        { method: "DELETE" },
      ),
    );
    assert.equal(forbiddenDeleteRes.status, 403);
    assert.equal(forbiddenDeleteRes.headers.get("cache-control"), "no-store");
  });
});
