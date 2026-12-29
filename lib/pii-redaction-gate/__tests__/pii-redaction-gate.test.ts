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
} from "@/app/api/v2/docusend_papermaker/pii-redaction-gate/handlers";
import {
  PII_REDACTION_GATE_EVENT_TYPE,
  PII_REDACTION_GATE_FEATURE_ID,
  PiiRedactionGateError,
  PiiRedactionGateService,
  type CreateRepositoryScanData,
  type ListScansInput,
  type PiiRedactionGateRecord,
  type PiiRedactionGateRepository,
  type UpdateRepositoryScanData,
  computeAuditChecksum,
  resolveGateSigningSecret,
  scanContentForPiiAndMnpi,
  verifyAuditChecksum,
} from "../index";

const TEST_SECRET = "test-signing-secret-r35-f54-0123456789";

class MockPiiRedactionGateRepository implements PiiRedactionGateRepository {
  public readonly rows = new Map<string, PiiRedactionGateRecord>();
  public createCalls = 0;
  public updateCalls = 0;
  public deleteCalls = 0;
  public listCalls = 0;
  public failNextCall: Error | null = null;
  private seq = 1;

  private maybeFail(): void {
    if (this.failNextCall) {
      const err = this.failNextCall;
      this.failNextCall = null;
      throw err;
    }
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PiiRedactionGateRecord | null> {
    this.maybeFail();
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return row;
      }
    }
    return null;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<PiiRedactionGateRecord | null> {
    this.maybeFail();
    const row = this.rows.get(id);
    if (!row || row.teamId !== teamId) return null;
    return row;
  }

  async list(
    teamId: string,
    input: ListScansInput = {},
  ): Promise<PiiRedactionGateRecord[]> {
    this.listCalls += 1;
    this.maybeFail();
    const matches = Array.from(this.rows.values()).filter((row) => {
      if (row.teamId !== teamId) return false;
      if (input.documentId && row.documentId !== input.documentId) return false;
      if (input.status && row.status !== input.status) return false;
      return true;
    });
    return matches.slice(0, input.limit ?? 50);
  }

  async create(
    data: CreateRepositoryScanData,
  ): Promise<PiiRedactionGateRecord> {
    this.createCalls += 1;
    this.maybeFail();
    const id = `scan-${this.seq++}`;
    const now = new Date();
    const record: PiiRedactionGateRecord = {
      id,
      teamId: data.teamId,
      idempotencyKey: data.idempotencyKey,
      documentId: data.documentId,
      findingsCount: data.findingsCount,
      findingsJson: data.findingsJson,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      createdByUserId: data.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(id, record);
    return record;
  }

  async updateWithVersion(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateRepositoryScanData,
  ): Promise<PiiRedactionGateRecord | null> {
    this.updateCalls += 1;
    this.maybeFail();
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return null;
    if (existing.version !== expectedVersion) return null;
    const updated: PiiRedactionGateRecord = {
      ...existing,
      status: data.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      updatedAt: new Date(),
    };
    this.rows.set(id, updated);
    return updated;
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    this.deleteCalls += 1;
    this.maybeFail();
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    this.rows.delete(id);
    return true;
  }
}

function makeAuthDeps(overrides?: Partial<AuthDependencies>): AuthDependencies {
  return {
    getSessionUserId: async () => "user-1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...(overrides ?? {}),
  };
}

describe("R35-F54 PII/MNPI Pre-Publish Redaction Gate", () => {
  let repo: MockPiiRedactionGateRepository;
  let circuitBreaker: TenantSlidingWindowCircuitBreaker;
  let rateLimiter: TenantTokenBucketRateLimiter;
  let service: PiiRedactionGateService;

  beforeEach(() => {
    repo = new MockPiiRedactionGateRepository();
    circuitBreaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    rateLimiter = new TenantTokenBucketRateLimiter(60, 1);
    service = new PiiRedactionGateService({
      repository: repo,
      circuitBreaker,
      rateLimiter,
      signingSecret: TEST_SECRET,
    });
  });

  it("detects SSN, email, payment card, and MNPI keywords and blocks publish", () => {
    const sample =
      "SSN 123-45-6789, email alice@example.com, card 4111 1111 1111 1111, unannounced merger memo.";
    const findings = scanContentForPiiAndMnpi(sample);
    const categories = new Set(findings.map((f) => f.category));
    assert.ok(categories.has("SSN"));
    assert.ok(categories.has("EMAIL"));
    assert.ok(categories.has("PAYMENT_CARD"));
    assert.ok(categories.has("MNPI"));
    assert.ok(findings.every((f) => !f.allowlisted));
  });

  it("approves scan when all findings are allowlisted", async () => {
    const result = await service.createScan("team-a", "user-1", {
      documentId: "doc-1",
      idempotencyKey: "idem-allow-1",
      content: "Contact press@company.com about our launch.",
      allowlist: ["press@company.com"],
    });
    assert.equal(result.record.status, "APPROVED");
    assert.equal(result.record.findingsCount, 1);
    assert.equal(result.record.findingsJson[0]?.allowlisted, true);
    assert.equal(result.event.specversion, "1.0");
    assert.equal(result.event.type, PII_REDACTION_GATE_EVENT_TYPE);
  });

  it("blocks scan when non-allowlisted PII/MNPI exists and deduplicates idempotency keys", async () => {
    const first = await service.createScan("team-a", "user-1", {
      documentId: "doc-2",
      idempotencyKey: "idem-dup-1",
      content: "Confidential earnings draft with SSN 123-45-6789.",
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.record.status, "BLOCKED");
    assert.equal(repo.createCalls, 1);

    const second = await service.createScan("team-a", "user-1", {
      documentId: "doc-2",
      idempotencyKey: "idem-dup-1",
      content: "Confidential earnings draft with SSN 123-45-6789.",
    });
    assert.equal(second.deduplicated, true);
    assert.equal(second.record.id, first.record.id);
    assert.equal(repo.createCalls, 1);
  });

  it("computes and verifies HMAC-SHA256 audit checksums and rejects missing secrets", () => {
    const envelope = {
      featureId: PII_REDACTION_GATE_FEATURE_ID,
      teamId: "team-a",
      documentId: "doc-crypto",
      idempotencyKey: "idem-crypto",
      findingsCount: 0,
      status: "APPROVED" as const,
      version: 1,
      createdByUserId: "user-1",
    };
    const checksum = computeAuditChecksum(envelope, TEST_SECRET);
    assert.equal(checksum.length, 64);
    assert.equal(verifyAuditChecksum(envelope, checksum, TEST_SECRET), true);
    assert.equal(
      verifyAuditChecksum(
        { ...envelope, status: "BLOCKED" },
        checksum,
        TEST_SECRET,
      ),
      false,
    );

    assert.throws(
      () => resolveGateSigningSecret(["NON_EXISTENT_F54_SECRET_ENV_VAR"]),
      EnvConfigError,
    );
  });

  it("enforces tenant isolation across teams", async () => {
    const created = await service.createScan("team-a", "user-1", {
      documentId: "doc-iso",
      idempotencyKey: "idem-iso",
      content: "Public clean document.",
    });

    const teamAList = await service.listScans("team-a");
    const teamBList = await service.listScans("team-b");
    assert.equal(teamAList.length, 1);
    assert.equal(teamBList.length, 0);

    await assert.rejects(
      () =>
        service.updateScanStatus("team-b", "user-2", {
          id: created.record.id,
          expectedVersion: 1,
          status: "ALLOWLISTED",
        }),
      (err: unknown) =>
        err instanceof PiiRedactionGateError && err.httpStatus === 404,
    );
  });

  it("enforces optimistic locking (409), rate limiting (429), and circuit breaker (503)", async () => {
    const created = await service.createScan("team-a", "user-1", {
      documentId: "doc-lock",
      idempotencyKey: "idem-lock",
      content: "MNPI memo.",
    });

    await assert.rejects(
      () =>
        service.updateScanStatus("team-a", "user-1", {
          id: created.record.id,
          expectedVersion: 99,
          status: "APPROVED",
        }),
      (err: unknown) =>
        err instanceof PiiRedactionGateError && err.httpStatus === 409,
    );

    const tightLimiter = new TenantTokenBucketRateLimiter(1, 0.01);
    const limitedService = new PiiRedactionGateService({
      repository: repo,
      rateLimiter: tightLimiter,
      signingSecret: TEST_SECRET,
    });
    await limitedService.listScans("team-rate");
    await assert.rejects(
      () => limitedService.listScans("team-rate"),
      (err: unknown) =>
        err instanceof PiiRedactionGateError && err.httpStatus === 429,
    );

    const cb = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const cbService = new PiiRedactionGateService({
      repository: repo,
      circuitBreaker: cb,
      signingSecret: TEST_SECRET,
    });
    for (let i = 0; i < 5; i += 1) {
      repo.failNextCall = new Error("DB failure");
      await assert.rejects(() => cbService.listScans("team-cb"));
    }
    await assert.rejects(
      () => cbService.listScans("team-cb"),
      (err: unknown) =>
        err instanceof PiiRedactionGateError && err.httpStatus === 503,
    );
  });

  it("handles route handlers with 200/201/400/401/403/409 and Cache-Control: no-store", async () => {
    const authDeps = makeAuthDeps();

    // 400 validation error
    const badReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/pii-redaction-gate?teamId=",
    );
    const badRes = await handleGet(badReq, { service, authDeps });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/pii-redaction-gate?teamId=team-a",
    );
    const unauthRes = await handleGet(unauthReq, {
      service,
      authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/pii-redaction-gate?teamId=team-a",
      { headers: { "x-tenant-id": "team-evil" } },
    );
    const spoofRes = await handleGet(spoofReq, { service, authDeps });
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 201 create scan
    const postReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/pii-redaction-gate",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team-a",
          documentId: "doc-http-1",
          idempotencyKey: "idem-http-1",
          content: "Clean publish text.",
        }),
      },
    );
    const postRes = await handlePost(postReq, { service, authDeps });
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const postBody = (await postRes.json()) as { item: PiiRedactionGateRecord };

    // 200 list
    const listReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/pii-redaction-gate?teamId=team-a",
    );
    const listRes = await handleGet(listReq, { service, authDeps });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    // 409 optimistic lock conflict
    const conflictReq = new Request(
      "http://localhost/api/v2/docusend_papermaker/pii-redaction-gate",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team-a",
          id: postBody.item.id,
          expectedVersion: 5,
          status: "BLOCKED",
        }),
      },
    );
    const conflictRes = await handlePatch(conflictReq, { service, authDeps });
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 delete
    const deleteReq = new Request(
      `http://localhost/api/v2/docusend_papermaker/pii-redaction-gate?teamId=team-a&id=${encodeURIComponent(postBody.item.id)}`,
      { method: "DELETE" },
    );
    const deleteRes = await handleDelete(deleteReq, { service, authDeps });
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
