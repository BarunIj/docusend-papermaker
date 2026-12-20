import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  handleDeleteForensicWatermarkGrid,
  handleGetForensicWatermarkGrids,
  handlePatchForensicWatermarkGrid,
  handlePostForensicWatermarkGrid,
} from "@/app/api/v2/docusend_papermaker/forensic-watermark-grid/handlers";
import {
  buildSteganographyCells,
  computeAuditChecksum,
  computeForensicHash,
  computeLuminanceAdaptiveAlpha,
  EVENT_TYPE_FORENSIC_WATERMARK_GRID,
  ForensicWatermarkGridError,
  ForensicWatermarkGridService,
  MAX_LUMINANCE_ALPHA,
  MIN_LUMINANCE_ALPHA,
  resolveWatermarkSigningSecret,
  verifyAuditChecksum,
  type ForensicWatermarkGridCreateRecordInput,
  type ForensicWatermarkGridRecord,
  type ForensicWatermarkGridRepository,
  type ForensicWatermarkGridUpdateRecordInput,
  type ListForensicWatermarkGridsInput,
} from "../index";

const TEST_SECRET = "test-forensic-watermark-secret-key-2026";

class InMemoryForensicWatermarkGridRepository implements ForensicWatermarkGridRepository {
  public readonly rows = new Map<string, ForensicWatermarkGridRecord>();
  private seq = 1;
  public failNextOperation = false;

  private maybeThrow(): void {
    if (this.failNextOperation) {
      throw new Error("Simulated Prisma connection failure");
    }
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<ForensicWatermarkGridRecord | null> {
    this.maybeThrow();
    const record = this.rows.get(id);
    if (!record || record.teamId !== teamId) return null;
    return record;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ForensicWatermarkGridRecord | null> {
    this.maybeThrow();
    for (const record of this.rows.values()) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey
      ) {
        return record;
      }
    }
    return null;
  }

  async list(
    input: ListForensicWatermarkGridsInput,
  ): Promise<ForensicWatermarkGridRecord[]> {
    this.maybeThrow();
    const out: ForensicWatermarkGridRecord[] = [];
    for (const record of this.rows.values()) {
      if (record.teamId !== input.teamId) continue;
      if (input.documentId && record.documentId !== input.documentId) continue;
      if (input.status && record.status !== input.status) continue;
      out.push(record);
    }
    return out.slice(0, input.limit ?? 50);
  }

  async create(
    input: ForensicWatermarkGridCreateRecordInput,
  ): Promise<ForensicWatermarkGridRecord> {
    this.maybeThrow();
    const now = new Date();
    const record: ForensicWatermarkGridRecord = {
      id: `grid_${this.seq++}`,
      ...input,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    return record;
  }

  async updateWithVersion(
    input: ForensicWatermarkGridUpdateRecordInput,
  ): Promise<ForensicWatermarkGridRecord | null> {
    this.maybeThrow();
    const existing = this.rows.get(input.id);
    if (
      !existing ||
      existing.teamId !== input.teamId ||
      existing.version !== input.expectedVersion
    ) {
      return null;
    }
    const updated: ForensicWatermarkGridRecord = {
      ...existing,
      status: input.status,
      luminanceAlpha: input.luminanceAlpha,
      gridDensity: input.gridDensity,
      auditChecksum: input.auditChecksum,
      payloadJson: input.payloadJson,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.rows.set(updated.id, updated);
    return updated;
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    this.maybeThrow();
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    return this.rows.delete(id);
  }
}

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): Partial<AuthDependencies> {
  return {
    getSessionUserId: async () => "user_admin_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_userId: string, teamId: string) => ({
      role: teamId === "team_member" ? "MEMBER" : "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F52 crypto & steganography", () => {
  it("computes deterministic SHA-256 forensic hash of viewerEmail|viewerIp|utcTimestamp", () => {
    const email = "Alice@Example.com";
    const ip = "203.0.113.42";
    const ts = "2026-12-19T04:05:00.000Z";
    const expected = createHash("sha256")
      .update(`${email.toLowerCase()}|${ip}|${ts}`, "utf8")
      .digest("hex");
    assert.equal(
      computeForensicHash({
        viewerEmail: email,
        viewerIp: ip,
        utcTimestamp: ts,
      }),
      expected,
    );
  });

  it("clamps luminance-adaptive alpha strictly to [0.08, 0.35]", () => {
    assert.equal(computeLuminanceAdaptiveAlpha(0), MIN_LUMINANCE_ALPHA);
    assert.equal(computeLuminanceAdaptiveAlpha(1), MAX_LUMINANCE_ALPHA);
    assert.equal(computeLuminanceAdaptiveAlpha(0.5, 0.01), MIN_LUMINANCE_ALPHA);
    assert.equal(computeLuminanceAdaptiveAlpha(0.5, 0.99), MAX_LUMINANCE_ALPHA);
    const mid = computeLuminanceAdaptiveAlpha(0.5);
    assert.ok(mid >= MIN_LUMINANCE_ALPHA && mid <= MAX_LUMINANCE_ALPHA);
  });

  it("embeds SHA-256 hash segments into steganography grid cells", () => {
    const forensicHash = computeForensicHash({
      viewerEmail: "viewer@example.com",
      viewerIp: "198.51.100.5",
      utcTimestamp: "2026-12-19T04:05:00.000Z",
    });
    const cells = buildSteganographyCells({
      forensicHash,
      clampedAlpha: 0.2,
      gridDensity: 4,
    });
    assert.equal(cells.length, 16);
    assert.equal(cells[0].token, forensicHash.slice(0, 4));
    for (const cell of cells) {
      assert.ok(
        cell.alpha >= MIN_LUMINANCE_ALPHA && cell.alpha <= MAX_LUMINANCE_ALPHA,
      );
    }
  });

  it("signs and verifies HMAC-SHA256 audit checksums and fails closed without secret", () => {
    const checksum = computeAuditChecksum({
      teamId: "team_a",
      documentId: "doc_1",
      forensicHash: "a".repeat(64),
      luminanceAlpha: 0.2,
      gridDensity: 6,
      status: "ACTIVE",
      version: 1,
      secret: TEST_SECRET,
    });
    assert.equal(
      verifyAuditChecksum({
        teamId: "team_a",
        documentId: "doc_1",
        forensicHash: "a".repeat(64),
        luminanceAlpha: 0.2,
        gridDensity: 6,
        status: "ACTIVE",
        version: 1,
        expectedChecksum: checksum,
        secret: TEST_SECRET,
      }),
      true,
    );
    assert.equal(
      verifyAuditChecksum({
        teamId: "team_a",
        documentId: "doc_1",
        forensicHash: "a".repeat(64),
        luminanceAlpha: 0.2,
        gridDensity: 6,
        status: "REVOKED",
        version: 1,
        expectedChecksum: checksum,
        secret: TEST_SECRET,
      }),
      false,
    );

    const prev1 = process.env.FORENSIC_WATERMARK_SIGNING_SECRET;
    const prev2 = process.env.DOCUSEND_SIGNING_SECRET;
    const prev3 = process.env.NEXTAUTH_SECRET;
    delete process.env.FORENSIC_WATERMARK_SIGNING_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    try {
      assert.throws(() => resolveWatermarkSigningSecret(), EnvConfigError);
    } finally {
      if (prev1 !== undefined)
        process.env.FORENSIC_WATERMARK_SIGNING_SECRET = prev1;
      if (prev2 !== undefined) process.env.DOCUSEND_SIGNING_SECRET = prev2;
      if (prev3 !== undefined) process.env.NEXTAUTH_SECRET = prev3;
    }
  });
});

describe("R35-F52 service resilience & tenant isolation", () => {
  it("deduplicates by idempotency key and enforces optimistic locking 409", async () => {
    const repo = new InMemoryForensicWatermarkGridRepository();
    const service = new ForensicWatermarkGridService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const first = await service.create(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem-1",
        documentId: "doc_1",
        viewerEmail: "alice@example.com",
        viewerIp: "203.0.113.10",
        ambientLuminance: 0.8,
        gridDensity: 6,
      },
      "user_1",
    );
    assert.equal(first.replayed, false);
    assert.equal(first.event.type, EVENT_TYPE_FORENSIC_WATERMARK_GRID);
    assert.equal(first.event.specversion, "1.0");

    const replay = await service.create(
      {
        teamId: "team_alpha",
        idempotencyKey: "idem-1",
        documentId: "doc_1",
        viewerEmail: "alice@example.com",
        viewerIp: "203.0.113.10",
      },
      "user_1",
    );
    assert.equal(replay.replayed, true);
    assert.equal(replay.data.id, first.data.id);

    // Tenant isolation: team_beta cannot see or update team_alpha's record
    const betaList = await service.list({ teamId: "team_beta" });
    assert.equal(betaList.data.length, 0);

    await assert.rejects(
      () =>
        service.update({
          teamId: "team_alpha",
          id: first.data.id,
          expectedVersion: 99,
          status: "ROTATED",
        }),
      (err: unknown) =>
        err instanceof ForensicWatermarkGridError && err.httpStatus === 409,
    );

    const updated = await service.update({
      teamId: "team_alpha",
      id: first.data.id,
      expectedVersion: 1,
      status: "ROTATED",
    });
    assert.equal(updated.data.version, 2);
    assert.equal(updated.data.status, "ROTATED");
  });

  it("enforces token-bucket rate limit (429) and sliding-window circuit breaker (5 fails / 30s)", async () => {
    const repo = new InMemoryForensicWatermarkGridRepository();
    const service = new ForensicWatermarkGridService({
      repository: repo,
      rateLimiter: new TenantTokenBucketRateLimiter(2, 0.01),
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      signingSecret: TEST_SECRET,
    });

    await service.list({ teamId: "team_rl" });
    await service.list({ teamId: "team_rl" });
    await assert.rejects(
      () => service.list({ teamId: "team_rl" }),
      (err: unknown) =>
        err instanceof ForensicWatermarkGridError && err.httpStatus === 429,
    );

    const cbRepo = new InMemoryForensicWatermarkGridRepository();
    cbRepo.failNextOperation = true;
    const cbService = new ForensicWatermarkGridService({
      repository: cbRepo,
      rateLimiter: new TenantTokenBucketRateLimiter(100, 10),
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
      signingSecret: TEST_SECRET,
    });

    for (let i = 0; i < 5; i++) {
      await assert.rejects(() => cbService.list({ teamId: "team_cb" }));
    }
    await assert.rejects(
      () => cbService.list({ teamId: "team_cb" }),
      (err: unknown) =>
        err instanceof ForensicWatermarkGridError &&
        err.httpStatus === 503 &&
        err.code === "CIRCUIT_BREAKER_OPEN",
    );
  });
});

describe("R35-F52 HTTP route handlers", () => {
  it("supports 201/200/400/401/403/409 and sets Cache-Control: no-store", async () => {
    const repo = new InMemoryForensicWatermarkGridRepository();
    const service = new ForensicWatermarkGridService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const baseUrl =
      "https://example.test/api/v2/docusend_papermaker/forensic-watermark-grid";

    // 401 unauthenticated
    const unauthRes = await handleGetForensicWatermarkGrids(
      new Request(`${baseUrl}?teamId=team_a`),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofRes = await handleGetForensicWatermarkGrids(
      new Request(`${baseUrl}?teamId=team_a`, {
        headers: { "x-tenant-id": "team_other" },
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 400 validation error
    const badRes = await handlePostForensicWatermarkGrid(
      new Request(baseUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ teamId: "team_a" }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 201 create
    const createRes = await handlePostForensicWatermarkGrid(
      new Request(baseUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          idempotencyKey: "http-idem-1",
          documentId: "doc_99",
          viewerEmail: "bob@example.com",
          viewerIp: "203.0.113.77",
          ambientLuminance: 0.4,
          gridDensity: 6,
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      item: ForensicWatermarkGridRecord;
    };

    // 200 list
    const listRes = await handleGetForensicWatermarkGrids(
      new Request(`${baseUrl}?teamId=team_a`),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");
    const listBody = (await listRes.json()) as {
      items: ForensicWatermarkGridRecord[];
    };
    assert.equal(listBody.items.length, 1);

    // 409 optimistic locking conflict
    const conflictRes = await handlePatchForensicWatermarkGrid(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          id: createdBody.item.id,
          expectedVersion: 5,
          status: "REVOKED",
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 403 insufficient role for MEMBER on PATCH
    const forbiddenRoleRes = await handlePatchForensicWatermarkGrid(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_member",
          id: createdBody.item.id,
          expectedVersion: 1,
          status: "REVOKED",
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(forbiddenRoleRes.status, 403);
    assert.equal(forbiddenRoleRes.headers.get("cache-control"), "no-store");

    // 200 delete
    const deleteRes = await handleDeleteForensicWatermarkGrid(
      new Request(
        `${baseUrl}?teamId=team_a&id=${encodeURIComponent(createdBody.item.id)}`,
        { method: "DELETE" },
      ),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
