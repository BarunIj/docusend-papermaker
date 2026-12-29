import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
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
} from "@/app/api/v2/docusend_papermaker/i18n-compliance/handlers";
import {
  computeBundleAuditChecksum,
  detectTextDirection,
  I18N_COMPLIANCE_EVENT_TYPE,
  I18nComplianceError,
  I18nComplianceService,
  isGzipBundleSlaCompliant,
  MAX_GZIP_BUNDLE_BYTES,
  verifyBundleAuditChecksum,
  type I18nComplianceRepository,
  type I18nOverrideBundleRecord,
  type ListI18nBundlesFilter,
  type RepositoryCreateData,
  type RepositoryUpdateData,
} from "../index.ts";

const TEST_SIGNING_SECRET = "test-signing-secret-r35-f33-minimum-16-chars";

class MockI18nComplianceRepository implements I18nComplianceRepository {
  public readonly records = new Map<string, I18nOverrideBundleRecord>();
  public failNextCount = 0;
  public calls: string[] = [];
  private seq = 1;

  private maybeFail(): void {
    if (this.failNextCount > 0) {
      this.failNextCount -= 1;
      throw new Error("Simulated Prisma connection failure");
    }
  }

  async findById(
    id: string,
    teamId: string,
  ): Promise<I18nOverrideBundleRecord | null> {
    this.calls.push(`findById:${teamId}:${id}`);
    this.maybeFail();
    const record = this.records.get(id);
    if (!record || record.teamId !== teamId) return null;
    return { ...record };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<I18nOverrideBundleRecord | null> {
    this.calls.push(`findByIdempotencyKey:${teamId}:${idempotencyKey}`);
    this.maybeFail();
    for (const record of this.records.values()) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey
      ) {
        return { ...record };
      }
    }
    return null;
  }

  async list(
    filter: ListI18nBundlesFilter,
  ): Promise<I18nOverrideBundleRecord[]> {
    this.calls.push(`list:${filter.teamId}`);
    this.maybeFail();
    const results: I18nOverrideBundleRecord[] = [];
    for (const record of this.records.values()) {
      if (record.teamId !== filter.teamId) continue;
      if (filter.locale && record.locale !== filter.locale) continue;
      if (filter.status && record.status !== filter.status) continue;
      if (filter.regionCode && record.regionCode !== filter.regionCode)
        continue;
      results.push({ ...record });
    }
    return results.slice(0, filter.limit ?? 50);
  }

  async create(data: RepositoryCreateData): Promise<I18nOverrideBundleRecord> {
    this.calls.push(`create:${data.teamId}:${data.locale}`);
    this.maybeFail();
    const now = new Date();
    const record: I18nOverrideBundleRecord = {
      id: `bundle_${this.seq++}`,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      locale: data.locale,
      direction: data.direction,
      regionCode: data.regionCode,
      gzipSizeBytes: data.gzipSizeBytes,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record };
  }

  async updateWithVersion(
    data: RepositoryUpdateData,
  ): Promise<I18nOverrideBundleRecord | null> {
    this.calls.push(
      `updateWithVersion:${data.teamId}:${data.id}:${data.expectedVersion}`,
    );
    this.maybeFail();
    const existing = this.records.get(data.id);
    if (
      !existing ||
      existing.teamId !== data.teamId ||
      existing.version !== data.expectedVersion
    ) {
      return null;
    }
    const updated: I18nOverrideBundleRecord = {
      ...existing,
      version: data.nextVersion,
      status: data.status,
      direction: data.direction,
      regionCode: data.regionCode,
      gzipSizeBytes: data.gzipSizeBytes,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      updatedAt: new Date(),
    };
    this.records.set(updated.id, updated);
    return { ...updated };
  }

  async deleteById(id: string, teamId: string): Promise<boolean> {
    this.calls.push(`deleteById:${teamId}:${id}`);
    this.maybeFail();
    const existing = this.records.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    this.records.delete(id);
    return true;
  }
}

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_admin_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F33 Full i18n, RTL & Regional Compliance Pack", () => {
  let repo: MockI18nComplianceRepository;
  let service: I18nComplianceService;

  beforeEach(() => {
    repo = new MockI18nComplianceRepository();
    service = new I18nComplianceService({
      repository: repo,
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      rateLimiter: new TenantTokenBucketRateLimiter(60, 1),
      signingSecret: TEST_SIGNING_SECRET,
    });
  });

  it("auto-detects RTL for ar, he, fa, ur locales and LTR otherwise", () => {
    assert.equal(detectTextDirection("ar"), "RTL");
    assert.equal(detectTextDirection("ar-SA"), "RTL");
    assert.equal(detectTextDirection("HE-IL"), "RTL");
    assert.equal(detectTextDirection("fa-IR"), "RTL");
    assert.equal(detectTextDirection("ur_PK"), "RTL");
    assert.equal(detectTextDirection("en-US"), "LTR");
    assert.equal(detectTextDirection("fr-FR"), "LTR");
    assert.equal(detectTextDirection("de"), "LTR");
  });

  it("enforces <15KB gzipped bundle SLA and marks oversized bundles DEGRADED", async () => {
    assert.equal(isGzipBundleSlaCompliant(MAX_GZIP_BUNDLE_BYTES - 1), true);
    assert.equal(isGzipBundleSlaCompliant(MAX_GZIP_BUNDLE_BYTES), false);

    const okResult = await service.createBundle({
      teamId: "team_a",
      idempotencyKey: "k-ok",
      locale: "ar-SA",
      regionCode: "MENA",
      gzipSizeBytes: 4096,
      payloadJson: { sign: "توقيع" },
      createdByUserId: "user_1",
    });
    assert.equal(okResult.bundle.direction, "RTL");
    assert.equal(okResult.bundle.slaCompliant, true);
    assert.equal(okResult.bundle.status, "PUBLISHED");
    assert.equal(okResult.degraded, false);
    assert.equal(okResult.event.specversion, "1.0");
    assert.equal(okResult.event.type, I18N_COMPLIANCE_EVENT_TYPE);

    const oversized = await service.createBundle({
      teamId: "team_a",
      idempotencyKey: "k-big",
      locale: "he-IL",
      regionCode: "IL",
      gzipSizeBytes: MAX_GZIP_BUNDLE_BYTES,
      payloadJson: { sign: "חתימה" },
      createdByUserId: "user_1",
    });
    assert.equal(oversized.bundle.direction, "RTL");
    assert.equal(oversized.bundle.slaCompliant, false);
    assert.equal(oversized.bundle.status, "DEGRADED");
    assert.equal(oversized.degraded, true);
    assert.ok(oversized.slaWarning);
  });

  it("computes and verifies HMAC-SHA256 audit checksums and fails without secret", () => {
    const baseInput = {
      teamId: "team_a",
      idempotencyKey: "idem-crypto-1",
      locale: "fa-IR",
      direction: "RTL" as const,
      regionCode: "IR",
      gzipSizeBytes: 2048,
      status: "PUBLISHED",
      version: 1,
      payloadJson: { b: 2, a: 1 },
    };

    const sig1 = computeBundleAuditChecksum(baseInput, TEST_SIGNING_SECRET);
    const sig2 = computeBundleAuditChecksum(
      { ...baseInput, payloadJson: { a: 1, b: 2 } },
      TEST_SIGNING_SECRET,
    );
    assert.equal(sig1, sig2);
    assert.equal(sig1.length, 64);
    assert.equal(
      verifyBundleAuditChecksum(baseInput, sig1, TEST_SIGNING_SECRET),
      true,
    );
    assert.equal(
      verifyBundleAuditChecksum(
        { ...baseInput, status: "ARCHIVED" },
        sig1,
        TEST_SIGNING_SECRET,
      ),
      false,
    );

    const prevI18n = process.env.I18N_COMPLIANCE_SIGNING_SECRET;
    const prevDocusend = process.env.DOCUSEND_SIGNING_SECRET;
    const prevNextAuth = process.env.NEXTAUTH_SECRET;
    delete process.env.I18N_COMPLIANCE_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(
        () => computeBundleAuditChecksum(baseInput),
        (err: unknown) => err instanceof EnvConfigError,
      );
    } finally {
      if (prevI18n !== undefined)
        process.env.I18N_COMPLIANCE_SIGNING_SECRET = prevI18n;
      if (prevDocusend !== undefined)
        process.env.DOCUSEND_SIGNING_SECRET = prevDocusend;
      if (prevNextAuth !== undefined)
        process.env.NEXTAUTH_SECRET = prevNextAuth;
    }
  });

  it("deduplicates idempotent creates, enforces optimistic locking (409), and isolates tenants", async () => {
    const first = await service.createBundle({
      teamId: "team_a",
      idempotencyKey: "dup-key",
      locale: "ur-PK",
      payloadJson: { hello: "سلام" },
      createdByUserId: "user_1",
    });
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.bundle.direction, "RTL");

    const replay = await service.createBundle({
      teamId: "team_a",
      idempotencyKey: "dup-key",
      locale: "ur-PK",
      payloadJson: { hello: "سلام" },
      createdByUserId: "user_1",
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.bundle.id, first.bundle.id);

    await assert.rejects(
      () => service.getBundleById(first.bundle.id, "team_b"),
      (err: unknown) =>
        err instanceof I18nComplianceError && err.httpStatus === 404,
    );

    const updated = await service.updateBundle({
      id: first.bundle.id,
      teamId: "team_a",
      expectedVersion: 1,
      status: "DRAFT",
    });
    assert.equal(updated.bundle.version, 2);
    assert.equal(updated.bundle.status, "DRAFT");

    await assert.rejects(
      () =>
        service.updateBundle({
          id: first.bundle.id,
          teamId: "team_a",
          expectedVersion: 1,
          status: "ARCHIVED",
        }),
      (err: unknown) =>
        err instanceof I18nComplianceError && err.httpStatus === 409,
    );
  });

  it("opens circuit breaker after 5 failures and enforces token-bucket 429", async () => {
    repo.failNextCount = 5;
    for (let i = 0; i < 5; i++) {
      await assert.rejects(() => service.listBundles({ teamId: "team_cb" }));
    }
    await assert.rejects(
      () => service.listBundles({ teamId: "team_cb" }),
      (err: unknown) =>
        err instanceof I18nComplianceError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_BREAKER_OPEN",
    );

    const limitedService = new I18nComplianceService({
      repository: repo,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0.01),
      signingSecret: TEST_SIGNING_SECRET,
    });
    await limitedService.listBundles({ teamId: "team_rl" });
    await assert.rejects(
      () => limitedService.listBundles({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof I18nComplianceError &&
        err.httpStatus === 429 &&
        (err.retryAfterSec ?? 0) >= 1,
    );
  });

  it("handles route handlers with 200/201/400/401/403/409 and Cache-Control: no-store", async () => {
    const authDeps = makeAuthDeps();

    // 400 validation error
    const badReq = new Request(
      "https://example.test/api/v2/docusend_papermaker/i18n-compliance",
    );
    const badRes = await handleGet(badReq, { service, authDeps });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthReq = new Request(
      "https://example.test/api/v2/docusend_papermaker/i18n-compliance?teamId=team_a",
    );
    const unauthRes = await handleGet(unauthReq, {
      service,
      authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofReq = new Request(
      "https://example.test/api/v2/docusend_papermaker/i18n-compliance?teamId=team_a",
      { headers: { "x-tenant-id": "team_evil" } },
    );
    const spoofRes = await handleGet(spoofReq, { service, authDeps });
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 201 create
    const createReq = new Request(
      "https://example.test/api/v2/docusend_papermaker/i18n-compliance",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "route-key-1",
        },
        body: JSON.stringify({
          teamId: "team_a",
          locale: "ar-AE",
          regionCode: "UAE",
          payloadJson: { sign: "توقيع" },
        }),
      },
    );
    const createRes = await handlePost(createReq, { service, authDeps });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdJson = (await createRes.json()) as {
      bundle: { id: string; direction: string; version: number };
      event: { type: string };
    };
    assert.equal(createdJson.bundle.direction, "RTL");
    assert.equal(createdJson.event.type, I18N_COMPLIANCE_EVENT_TYPE);

    // 200 list
    const listReq = new Request(
      "https://example.test/api/v2/docusend_papermaker/i18n-compliance?teamId=team_a",
    );
    const listRes = await handleGet(listReq, { service, authDeps });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    // 409 optimistic lock conflict
    const conflictReq = new Request(
      "https://example.test/api/v2/docusend_papermaker/i18n-compliance",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          id: createdJson.bundle.id,
          expectedVersion: 99,
          status: "ARCHIVED",
        }),
      },
    );
    const conflictRes = await handlePatch(conflictReq, { service, authDeps });
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 delete
    const deleteReq = new Request(
      `https://example.test/api/v2/docusend_papermaker/i18n-compliance?teamId=team_a&id=${createdJson.bundle.id}&expectedVersion=1`,
      { method: "DELETE" },
    );
    const deleteRes = await handleDelete(deleteReq, { service, authDeps });
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
    assert.ok(repo.calls.some((c) => c.startsWith("create:team_a:ar-AE")));
  });
});
