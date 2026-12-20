import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { createExcelCellMaskingHandlers } from "@/app/api/v2/docusend_papermaker/excel-cell-masking/handlers";
import {
  applyCellMasking,
  computeAuditChecksum,
  EVENT_TYPE,
  ExcelCellMaskingService,
  ExcelCellMaskingServiceError,
  FEATURE_ID,
  MASKED_CELL_PLACEHOLDER,
  verifyAuditChecksum,
  type ExcelCellMaskingPolicyRecord,
  type ExcelCellMaskingRepository,
  type RepositoryCreateParams,
  type RepositoryListParams,
  type RepositoryUpdateParams,
} from "@/lib/excel-cell-masking";

const TEST_SECRET = "test-signing-secret-at-least-16-chars";

class InMemoryExcelCellMaskingRepository implements ExcelCellMaskingRepository {
  private rows: ExcelCellMaskingPolicyRecord[] = [];
  private seq = 1;
  public failNext = false;

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ExcelCellMaskingPolicyRecord | null> {
    if (this.failNext) {
      throw new Error("Simulated DB outage");
    }
    return (
      this.rows.find(
        (r) => r.teamId === teamId && r.idempotencyKey === idempotencyKey,
      ) ?? null
    );
  }

  async findByIdAndTeam(
    id: string,
    teamId: string,
  ): Promise<ExcelCellMaskingPolicyRecord | null> {
    if (this.failNext) {
      throw new Error("Simulated DB outage");
    }
    return this.rows.find((r) => r.id === id && r.teamId === teamId) ?? null;
  }

  async listByTeam(
    params: RepositoryListParams,
  ): Promise<ExcelCellMaskingPolicyRecord[]> {
    if (this.failNext) {
      throw new Error("Simulated DB outage");
    }
    return this.rows.filter((r) => {
      if (r.teamId !== params.teamId) return false;
      if (params.documentId && r.documentId !== params.documentId) return false;
      if (params.status && r.status !== params.status) return false;
      return true;
    });
  }

  async create(
    params: RepositoryCreateParams,
  ): Promise<ExcelCellMaskingPolicyRecord> {
    if (this.failNext) {
      throw new Error("Simulated DB outage");
    }
    const now = new Date();
    const record: ExcelCellMaskingPolicyRecord = {
      id: `pol_${this.seq++}`,
      teamId: params.teamId,
      idempotencyKey: params.idempotencyKey,
      documentId: params.documentId,
      maskedTabsJson: params.maskedTabsJson,
      maskedColumnsJson: params.maskedColumnsJson,
      stripFormulas: params.stripFormulas,
      allowRawDownload: params.allowRawDownload,
      status: params.status,
      version: params.version,
      auditChecksum: params.auditChecksum,
      payloadJson: params.payloadJson,
      createdByUserId: params.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.push(record);
    return record;
  }

  async updateWithVersion(
    params: RepositoryUpdateParams,
  ): Promise<ExcelCellMaskingPolicyRecord | null> {
    if (this.failNext) {
      throw new Error("Simulated DB outage");
    }
    const idx = this.rows.findIndex(
      (r) =>
        r.id === params.id &&
        r.teamId === params.teamId &&
        r.version === params.expectedVersion,
    );
    if (idx === -1) return null;
    const current = this.rows[idx];
    const updated: ExcelCellMaskingPolicyRecord = {
      ...current,
      status: params.status ?? current.status,
      maskedTabsJson: params.maskedTabsJson ?? current.maskedTabsJson,
      maskedColumnsJson: params.maskedColumnsJson ?? current.maskedColumnsJson,
      stripFormulas: params.stripFormulas ?? current.stripFormulas,
      allowRawDownload: params.allowRawDownload ?? current.allowRawDownload,
      version: current.version + 1,
      auditChecksum: params.auditChecksum,
      payloadJson: params.payloadJson,
      updatedAt: new Date(),
    };
    this.rows[idx] = updated;
    return updated;
  }

  async deleteByIdAndTeam(id: string, teamId: string): Promise<boolean> {
    if (this.failNext) {
      throw new Error("Simulated DB outage");
    }
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => !(r.id === id && r.teamId === teamId));
    return this.rows.length < before;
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

describe("R35-F51 Cell-Level Excel/CSV Formula & Tab Masking", () => {
  it("strips formulas to display values, filters hidden/masked tabs and columns, and disables raw download", () => {
    const result = applyCellMasking({
      sheets: [
        {
          tabName: "Summary",
          rows: [
            [
              {
                column: "Revenue",
                displayValue: "$1,250,000",
                formula: "=SUM(B2:B20)",
              },
              {
                column: "SSN",
                displayValue: "123-45-6789",
                formula: "=CONCATENATE(A1,B1)",
              },
              {
                column: "RawFormulaDisplay",
                displayValue: "=VLOOKUP(A2,Payroll!A:B,2,FALSE)",
              },
            ],
          ],
        },
        {
          tabName: "Payroll",
          rows: [[{ column: "Salary", displayValue: "$200,000" }]],
        },
        {
          tabName: "ScratchHidden",
          hidden: true,
          rows: [[{ column: "Secret", displayValue: "42" }]],
        },
      ],
      maskedTabs: ["payroll"],
      maskedColumns: ["SSN"],
      stripFormulas: true,
    });

    assert.equal(result.allowRawDownload, false);
    assert.equal(result.hiddenTabCount, 2);
    assert.equal(result.maskedColumnCount, 1);
    assert.equal(result.formulasStrippedCount, 3);
    assert.equal(result.visibleTabs.length, 1);
    assert.equal(result.visibleTabs[0].tabName, "Summary");

    const row = result.visibleTabs[0].rows[0];
    assert.equal(row[0].displayValue, "$1,250,000");
    assert.equal(row[0].formulaStripped, true);
    assert.equal("formula" in row[0], false);
    assert.equal(row[1].displayValue, MASKED_CELL_PLACEHOLDER);
    assert.equal(row[1].masked, true);
    assert.equal(row[2].displayValue, MASKED_CELL_PLACEHOLDER);
    assert.equal(row[2].formulaStripped, true);

    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes("=SUM("), false);
    assert.equal(serialized.includes("=VLOOKUP("), false);
    assert.equal(serialized.includes("123-45-6789"), false);
  });

  it("computes and verifies deterministic HMAC-SHA256 audit checksums", () => {
    const checksumA = computeAuditChecksum({ b: 2, a: 1 }, TEST_SECRET);
    const checksumB = computeAuditChecksum({ a: 1, b: 2 }, TEST_SECRET);
    assert.equal(checksumA, checksumB);
    assert.match(checksumA, /^[a-f0-9]{64}$/);
    assert.equal(
      verifyAuditChecksum({ a: 1, b: 2 }, checksumA, TEST_SECRET),
      true,
    );
    assert.equal(
      verifyAuditChecksum({ a: 1, b: 3 }, checksumA, TEST_SECRET),
      false,
    );
  });

  it("enforces idempotency, optimistic locking 409, tenant isolation, rate limit 429, and circuit breaker 503", async () => {
    const repo = new InMemoryExcelCellMaskingRepository();
    const rateLimiter = new TenantTokenBucketRateLimiter(20, 0);
    const circuitBreaker = new TenantSlidingWindowCircuitBreaker(
      5,
      30_000,
      15_000,
    );
    const service = new ExcelCellMaskingService({
      repository: repo,
      rateLimiter,
      circuitBreaker,
      signingSecret: TEST_SECRET,
    });

    const created = await service.createPolicy({
      teamId: "team_a",
      idempotencyKey: "idem_1",
      documentId: "doc_1",
      maskedTabs: ["Hidden"],
      maskedColumns: ["SSN"],
      stripFormulas: true,
      allowRawDownload: false,
      createdByUserId: "user_1",
    });
    assert.equal(created.replayed, false);
    assert.equal(created.event.specversion, "1.0");
    assert.equal(created.event.type, EVENT_TYPE);
    assert.equal(created.event.data.featureId, FEATURE_ID);

    const replayed = await service.createPolicy({
      teamId: "team_a",
      idempotencyKey: "idem_1",
      documentId: "doc_1",
      maskedTabs: ["Hidden"],
      maskedColumns: ["SSN"],
      stripFormulas: true,
      allowRawDownload: false,
      createdByUserId: "user_1",
    });
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.item.id, created.item.id);

    // Tenant isolation
    const teamBList = await service.listPolicies({ teamId: "team_b" });
    assert.equal(teamBList.length, 0);

    // Optimistic locking 409
    const updated = await service.updatePolicy({
      id: created.item.id,
      teamId: "team_a",
      expectedVersion: 1,
      status: "PAUSED",
    });
    assert.equal(updated.item.version, 2);
    assert.equal(updated.item.status, "PAUSED");

    await assert.rejects(
      () =>
        service.updatePolicy({
          id: created.item.id,
          teamId: "team_a",
          expectedVersion: 1,
          status: "REVOKED",
        }),
      (err: unknown) =>
        err instanceof ExcelCellMaskingServiceError && err.httpStatus === 409,
    );

    // Circuit breaker opens after 5 failures within 30s
    const cbRepo = new InMemoryExcelCellMaskingRepository();
    cbRepo.failNext = true;
    const cbService = new ExcelCellMaskingService({
      repository: cbRepo,
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      signingSecret: TEST_SECRET,
    });
    for (let i = 0; i < 5; i++) {
      await assert.rejects(
        () => cbService.listPolicies({ teamId: "team_cb" }),
        (err: unknown) =>
          err instanceof ExcelCellMaskingServiceError && err.httpStatus === 500,
      );
    }
    await assert.rejects(
      () => cbService.listPolicies({ teamId: "team_cb" }),
      (err: unknown) =>
        err instanceof ExcelCellMaskingServiceError && err.httpStatus === 503,
    );

    // Token bucket rate limiter 429
    const rlService = new ExcelCellMaskingService({
      repository: new InMemoryExcelCellMaskingRepository(),
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0),
      signingSecret: TEST_SECRET,
    });
    await rlService.listPolicies({ teamId: "team_rl" });
    await assert.rejects(
      () => rlService.listPolicies({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof ExcelCellMaskingServiceError && err.httpStatus === 429,
    );
  });

  it("route handlers enforce auth, validation, RBAC, conflict, and Cache-Control: no-store", async () => {
    const repo = new InMemoryExcelCellMaskingRepository();
    const service = new ExcelCellMaskingService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const baseUrl =
      "http://localhost/api/v2/docusend_papermaker/excel-cell-masking";

    // 401 unauthenticated
    const unauthHandlers = createExcelCellMaskingHandlers({
      service,
      authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
    });
    const res401 = await unauthHandlers.GET(
      new Request(`${baseUrl}?teamId=team_a`),
    );
    assert.equal(res401.status, 401);
    assert.equal(res401.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const adminHandlers = createExcelCellMaskingHandlers({
      service,
      authDeps: makeAuthDeps(),
    });
    const res403Spoof = await adminHandlers.GET(
      new Request(`${baseUrl}?teamId=team_a`, {
        headers: { "x-tenant-id": "team_other" },
      }),
    );
    assert.equal(res403Spoof.status, 403);
    assert.equal(res403Spoof.headers.get("cache-control"), "no-store");

    // 400 validation error
    const res400 = await adminHandlers.GET(new Request(baseUrl));
    assert.equal(res400.status, 400);
    assert.equal(res400.headers.get("cache-control"), "no-store");

    // 201 create
    const res201 = await adminHandlers.POST(
      new Request(baseUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          idempotencyKey: "http_idem_1",
          documentId: "doc_http_1",
          maskedTabs: ["Internal"],
          maskedColumns: ["Margin"],
          stripFormulas: true,
          allowRawDownload: false,
        }),
      }),
    );
    assert.equal(res201.status, 201);
    assert.equal(res201.headers.get("cache-control"), "no-store");
    const createdBody = (await res201.json()) as {
      item: { id: string; version: number };
    };

    // 200 list
    const res200 = await adminHandlers.GET(
      new Request(`${baseUrl}?teamId=team_a`),
    );
    assert.equal(res200.status, 200);
    assert.equal(res200.headers.get("cache-control"), "no-store");

    // 409 version conflict
    const res409 = await adminHandlers.PATCH(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.item.id,
          teamId: "team_a",
          expectedVersion: 99,
          status: "PAUSED",
        }),
      }),
    );
    assert.equal(res409.status, 409);
    assert.equal(res409.headers.get("cache-control"), "no-store");

    // 200 delete
    const resDel = await adminHandlers.DELETE(
      new Request(`${baseUrl}?teamId=team_a&id=${createdBody.item.id}`, {
        method: "DELETE",
      }),
    );
    assert.equal(resDel.status, 200);
    assert.equal(resDel.headers.get("cache-control"), "no-store");
  });
});
