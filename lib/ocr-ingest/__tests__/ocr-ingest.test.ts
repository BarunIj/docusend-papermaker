import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
} from "@/app/api/v2/docusend_papermaker/ocr-ingest/handlers";
import {
  computeOcrAuditChecksum,
  InMemoryOcrIngestRepository,
  OCR_INGEST_EVENT_TYPE,
  OCR_INGEST_FEATURE_ID,
  OcrIngestService,
  OcrIngestServiceError,
  PrismaOcrIngestRepository,
  selectOcrEngine,
  verifyOcrAuditChecksum,
  type OcrExtractionJobRecord,
  type OcrIngestCloudEvent,
  type PrismaClientWithOcrJob,
} from "@/lib/ocr-ingest";

const TEST_SIGNING_SECRET = "test-ocr-ingest-secret-key-32bytes-min";

function createAuthDeps(
  overrides: {
    sessionUserId?: string | null;
    role?: string;
    membershipExists?: boolean;
    blocked?: boolean;
  } = {},
): AuthDependencies {
  const {
    sessionUserId = "user_admin_1",
    role = "ADMIN",
    membershipExists = true,
    blocked = false,
  } = overrides;

  return {
    getSessionUserId: async () => sessionUserId,
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () =>
      membershipExists
        ? {
            role,
            status: "ACTIVE",
            blockedAt: blocked ? new Date() : null,
          }
        : null,
  };
}

describe("R35-F30 Engine Routing & Real Node Crypto", () => {
  it("routes handwriting and low-confidence documents to MINICPM_V", () => {
    const handwriting = selectOcrEngine({ hasHandwriting: true });
    assert.equal(handwriting.engineTier, "MINICPM_V");
    assert.equal(handwriting.routingReason, "vlm_escalation_handwriting");

    const lowConf = selectOcrEngine({ confidenceScore: 0.65 });
    assert.equal(lowConf.engineTier, "MINICPM_V");
    assert.equal(lowConf.routingReason, "vlm_escalation_low_confidence");
  });

  it("routes complex tables and multi-script docs to PADDLE_OCR", () => {
    const tables = selectOcrEngine({ hasComplexTables: true });
    assert.equal(tables.engineTier, "PADDLE_OCR");

    const multiScript = selectOcrEngine({ languageHints: ["hi-IN"] });
    assert.equal(multiScript.engineTier, "PADDLE_OCR");
    assert.equal(multiScript.routingReason, "neural_layout_multi_script");
  });

  it("routes low-DPI/default docs to SURYA_FAST and high-confidence digital docs to TESSERACT_CPU", () => {
    const surya = selectOcrEngine({ isLowScanDpi: true });
    assert.equal(surya.engineTier, "SURYA_FAST");

    const cpu = selectOcrEngine({ confidenceScore: 0.98 });
    assert.equal(cpu.engineTier, "TESSERACT_CPU");
    assert.equal(cpu.routingReason, "cpu_fast_path_high_confidence_digital");
  });

  it("computes and verifies HMAC-SHA256 audit checksums and fails closed without a secret", () => {
    const input = {
      teamId: "team_a",
      idempotencyKey: "idem_crypto_01",
      documentId: "doc_01",
      engineTier: "SURYA_FAST" as const,
      pageCount: 4,
      confidenceScore: 0.95,
      msPerPage: 110,
      status: "COMPLETED" as const,
      version: 1,
      createdByUserId: "user_1",
    };

    const hex = computeOcrAuditChecksum(input, TEST_SIGNING_SECRET);
    assert.match(hex, /^[a-f0-9]{64}$/);
    assert.equal(verifyOcrAuditChecksum(input, hex, TEST_SIGNING_SECRET), true);
    assert.equal(
      verifyOcrAuditChecksum(
        { ...input, pageCount: 5 },
        hex,
        TEST_SIGNING_SECRET,
      ),
      false,
    );

    const prevOcr = process.env.OCR_INGEST_SIGNING_SECRET;
    const prevDocu = process.env.DOCUSEND_SIGNING_SECRET;
    const prevNextAuth = process.env.NEXTAUTH_SECRET;
    delete process.env.OCR_INGEST_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(() => computeOcrAuditChecksum(input), EnvConfigError);
    } finally {
      if (prevOcr !== undefined)
        process.env.OCR_INGEST_SIGNING_SECRET = prevOcr;
      if (prevDocu !== undefined)
        process.env.DOCUSEND_SIGNING_SECRET = prevDocu;
      if (prevNextAuth !== undefined)
        process.env.NEXTAUTH_SECRET = prevNextAuth;
    }
  });
});

describe("R35-F30 Service Resilience, Idempotency, Optimistic Locking & Tenant Isolation", () => {
  let repo: InMemoryOcrIngestRepository;
  let emittedEvents: OcrIngestCloudEvent[];
  let nowMs: number;
  let service: OcrIngestService;

  beforeEach(() => {
    repo = new InMemoryOcrIngestRepository();
    emittedEvents = [];
    nowMs = 1_700_000_000_000;
    service = new OcrIngestService({
      repository: repo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(10, 1),
      signingSecret: TEST_SIGNING_SECRET,
      onEvent: (ev) => emittedEvents.push(ev),
      now: () => nowMs,
    });
  });

  it("deduplicates by [teamId, idempotencyKey] and emits CloudEvents 1.0", async () => {
    const first = await service.createJob(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem_doc_001",
        documentId: "doc_001",
        filename: "contract.pdf",
        pageCount: 3,
      },
      "user_1",
    );

    assert.equal(first.idempotentReplay, false);
    assert.equal(first.degraded, false);
    assert.equal(first.event.specversion, "1.0");
    assert.equal(first.event.type, OCR_INGEST_EVENT_TYPE);
    assert.equal(first.event.data.featureId, OCR_INGEST_FEATURE_ID);

    const replay = await service.createJob(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem_doc_001",
        documentId: "doc_001",
        filename: "contract.pdf",
        pageCount: 3,
      },
      "user_1",
    );

    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.job.id, first.job.id);
    assert.equal(emittedEvents.length, 2);
  });

  it("enforces strict tenant isolation across teams", async () => {
    const created = await service.createJob(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem_tenant_01",
        documentId: "doc_secret",
        filename: "secret.pdf",
      },
      "user_alpha",
    );

    await assert.rejects(
      () => service.getJobById("team_beta", created.job.id),
      (err: unknown) =>
        err instanceof OcrIngestServiceError && err.httpStatus === 404,
    );

    await assert.rejects(
      () =>
        service.updateJob(
          {
            teamId: "team_beta",
            id: created.job.id,
            expectedVersion: 1,
            status: "FAILED",
          },
          "user_beta",
        ),
      (err: unknown) =>
        err instanceof OcrIngestServiceError && err.httpStatus === 404,
    );

    await assert.rejects(
      () =>
        service.deleteJob(
          { teamId: "team_beta", id: created.job.id },
          "user_beta",
        ),
      (err: unknown) =>
        err instanceof OcrIngestServiceError && err.httpStatus === 404,
    );
  });

  it("enforces optimistic locking with 409 VERSION_CONFLICT", async () => {
    const created = await service.createJob(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem_lock_01",
        documentId: "doc_lock",
        filename: "scan.pdf",
      },
      "user_1",
    );

    const updated = await service.updateJob(
      {
        teamId: "team_alpha",
        id: created.job.id,
        expectedVersion: 1,
        status: "PROCESSING",
      },
      "user_1",
    );
    assert.equal(updated.job.version, 2);

    await assert.rejects(
      () =>
        service.updateJob(
          {
            teamId: "team_alpha",
            id: created.job.id,
            expectedVersion: 1,
            status: "COMPLETED",
          },
          "user_1",
        ),
      (err: unknown) =>
        err instanceof OcrIngestServiceError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );
  });

  it("opens sliding-window circuit breaker after 5 failures within 30s and degrades to TESSERACT_CPU", async () => {
    for (let i = 0; i < 4; i += 1) {
      nowMs += 1_000;
      assert.equal(service.recordUpstreamFailure("team_alpha"), false);
    }
    nowMs += 1_000;
    assert.equal(service.recordUpstreamFailure("team_alpha"), true);
    assert.equal(service.isCircuitOpen("team_alpha"), true);

    const degradedResult = await service.createJob(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem_degraded_01",
        documentId: "doc_handwritten",
        filename: "notes.pdf",
        hasHandwriting: true,
      },
      "user_1",
    );

    assert.equal(degradedResult.degraded, true);
    assert.equal(degradedResult.job.status, "DEGRADED");
    assert.equal(degradedResult.job.engineTier, "TESSERACT_CPU");
    assert.equal(degradedResult.event.data.action, "DEGRADED");
  });

  it("enforces token-bucket rate limit with 429 and retryAfterSec", async () => {
    const tightService = new OcrIngestService({
      repository: repo,
      rateLimiter: new TenantTokenBucketRateLimiter(2, 1),
      signingSecret: TEST_SIGNING_SECRET,
      now: () => nowMs,
    });

    await tightService.listJobs({ teamId: "team_burst" });
    await tightService.listJobs({ teamId: "team_burst" });

    await assert.rejects(
      () => tightService.listJobs({ teamId: "team_burst" }),
      (err: unknown) =>
        err instanceof OcrIngestServiceError &&
        err.httpStatus === 429 &&
        err.code === "RATE_LIMIT_EXCEEDED" &&
        (err.retryAfterSec ?? 0) >= 1,
    );
  });
});

describe("R35-F30 Mock Prisma Repository Calls", () => {
  it("delegates CRUD and optimistic lock operations to prisma.ocrExtractionJob", async () => {
    const calls: string[] = [];
    const now = new Date();
    const mockRow: OcrExtractionJobRecord = {
      id: "ocr_prisma_01",
      teamId: "team_prisma",
      idempotencyKey: "idem_prisma_01",
      documentId: "doc_prisma",
      engineTier: "PADDLE_OCR",
      pageCount: 2,
      confidenceScore: 0.96,
      msPerPage: 165,
      status: "COMPLETED",
      version: 1,
      auditChecksum: "a".repeat(64),
      payloadJson: {
        sourceType: "EMAIL_ATTACHMENT",
        filename: "statement.pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 2048,
        languageHints: ["en"],
        hasHandwriting: false,
        hasComplexTables: true,
        isLowScanDpi: false,
        routingReason: "neural_layout_complex_tables",
      },
      createdByUserId: "user_prisma",
      createdAt: now,
      updatedAt: now,
    };

    const mockPrisma: PrismaClientWithOcrJob = {
      ocrExtractionJob: {
        findFirst: async (args) => {
          calls.push(`findFirst:${JSON.stringify(args.where)}`);
          return mockRow;
        },
        findUnique: async (args) => {
          calls.push(`findUnique:${JSON.stringify(args.where)}`);
          return mockRow;
        },
        findMany: async (args) => {
          calls.push(`findMany:${JSON.stringify(args.where)}`);
          return [mockRow];
        },
        create: async (args) => {
          calls.push(`create:${String(args.data.idempotencyKey)}`);
          return mockRow;
        },
        updateMany: async (args) => {
          calls.push(`updateMany:v${String(args.where.version)}`);
          return { count: 1 };
        },
        deleteMany: async (args) => {
          calls.push(`deleteMany:${String(args.where.id)}`);
          return { count: 1 };
        },
      },
    };

    const prismaRepo = new PrismaOcrIngestRepository(mockPrisma);

    const byKey = await prismaRepo.findByIdempotencyKey(
      "team_prisma",
      "idem_prisma_01",
    );
    assert.equal(byKey?.id, "ocr_prisma_01");

    const listed = await prismaRepo.listByTeam({ teamId: "team_prisma" });
    assert.equal(listed.length, 1);

    const created = await prismaRepo.create({
      teamId: mockRow.teamId,
      idempotencyKey: mockRow.idempotencyKey,
      documentId: mockRow.documentId,
      engineTier: mockRow.engineTier,
      pageCount: mockRow.pageCount,
      confidenceScore: mockRow.confidenceScore,
      msPerPage: mockRow.msPerPage,
      status: mockRow.status,
      version: 1,
      auditChecksum: mockRow.auditChecksum,
      payloadJson: mockRow.payloadJson,
      createdByUserId: mockRow.createdByUserId,
    });
    assert.equal(created.id, "ocr_prisma_01");

    const updated = await prismaRepo.updateWithOptimisticLock({
      teamId: "team_prisma",
      id: "ocr_prisma_01",
      expectedVersion: 1,
      nextVersion: 2,
      status: "PROCESSING",
      engineTier: "PADDLE_OCR",
      confidenceScore: 0.96,
      msPerPage: 165,
      auditChecksum: "b".repeat(64),
      payloadJson: mockRow.payloadJson,
    });
    assert.ok(updated);

    const deleted = await prismaRepo.deleteById("team_prisma", "ocr_prisma_01");
    assert.equal(deleted, true);

    assert.ok(
      calls.some(
        (c) =>
          c.startsWith("findUnique:") && c.includes("teamId_idempotencyKey"),
      ),
    );
    assert.ok(calls.some((c) => c.startsWith("findMany:")));
    assert.ok(calls.some((c) => c.startsWith("create:idem_prisma_01")));
    assert.ok(calls.some((c) => c.startsWith("updateMany:v1")));
    assert.ok(calls.some((c) => c.startsWith("deleteMany:ocr_prisma_01")));
  });
});

describe("R35-F30 Route Handlers (200/201/400/401/403/409 + Cache-Control: no-store)", () => {
  let service: OcrIngestService;

  beforeEach(() => {
    service = new OcrIngestService({
      repository: new InMemoryOcrIngestRepository(),
      signingSecret: TEST_SIGNING_SECRET,
    });
  });

  it("handles POST 201 -> replay 200 -> GET 200 -> PATCH 200 & 409 -> DELETE 200 with Cache-Control: no-store", async () => {
    const authDeps = createAuthDeps({ role: "ADMIN" });

    const createReq = new Request(
      "https://app.docusend.test/api/v2/docusend_papermaker/ocr-ingest",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId: "team_1",
          idempotencyKey: "idem_http_01",
          documentId: "doc_http_01",
          filename: "invoice.pdf",
          pageCount: 2,
          hasComplexTables: true,
        }),
      },
    );

    const createRes = await handlePost(createReq, { service, authDeps });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      job: OcrExtractionJobRecord;
      idempotentReplay: boolean;
    };
    assert.equal(createdBody.idempotentReplay, false);
    assert.equal(createdBody.job.engineTier, "PADDLE_OCR");

    const replayRes = await handlePost(
      new Request(
        "https://app.docusend.test/api/v2/docusend_papermaker/ocr-ingest",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            idempotencyKey: "idem_http_01",
            documentId: "doc_http_01",
            filename: "invoice.pdf",
            pageCount: 2,
            hasComplexTables: true,
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.headers.get("cache-control"), "no-store");

    const listRes = await handleGet(
      new Request(
        "https://app.docusend.test/api/v2/docusend_papermaker/ocr-ingest?teamId=team_1",
      ),
      { service, authDeps },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");
    const listBody = (await listRes.json()) as { count: number };
    assert.equal(listBody.count, 1);

    const patchRes = await handlePatch(
      new Request(
        "https://app.docusend.test/api/v2/docusend_papermaker/ocr-ingest",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            id: createdBody.job.id,
            expectedVersion: 1,
            status: "COMPLETED",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    const conflictRes = await handlePatch(
      new Request(
        "https://app.docusend.test/api/v2/docusend_papermaker/ocr-ingest",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            id: createdBody.job.id,
            expectedVersion: 1,
            status: "FAILED",
          }),
        },
      ),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    const deleteRes = await handleDelete(
      new Request(
        `https://app.docusend.test/api/v2/docusend_papermaker/ocr-ingest?teamId=team_1&id=${createdBody.job.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });

  it("returns 400 on missing teamId, 401 when unauthenticated, and 403 on spoofed headers or insufficient role", async () => {
    const missingTeamRes = await handleGet(
      new Request(
        "https://app.docusend.test/api/v2/docusend_papermaker/ocr-ingest",
      ),
      { service, authDeps: createAuthDeps() },
    );
    assert.equal(missingTeamRes.status, 400);
    assert.equal(missingTeamRes.headers.get("cache-control"), "no-store");

    const unauthRes = await handleGet(
      new Request(
        "https://app.docusend.test/api/v2/docusend_papermaker/ocr-ingest?teamId=team_1",
      ),
      { service, authDeps: createAuthDeps({ sessionUserId: null }) },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    const spoofedRes = await handleGet(
      new Request(
        "https://app.docusend.test/api/v2/docusend_papermaker/ocr-ingest?teamId=team_1",
        { headers: { "x-tenant-id": "team_evil" } },
      ),
      { service, authDeps: createAuthDeps() },
    );
    assert.equal(spoofedRes.status, 403);
    assert.equal(spoofedRes.headers.get("cache-control"), "no-store");

    const memberPatchRes = await handlePatch(
      new Request(
        "https://app.docusend.test/api/v2/docusend_papermaker/ocr-ingest",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            teamId: "team_1",
            id: "ocr_any",
            expectedVersion: 1,
            status: "FAILED",
          }),
        },
      ),
      { service, authDeps: createAuthDeps({ role: "MEMBER" }) },
    );
    assert.equal(memberPatchRes.status, 403);
    assert.equal(memberPatchRes.headers.get("cache-control"), "no-store");
  });
});
