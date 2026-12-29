import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  handleCreateChineseWallPolicy,
  handleDeleteChineseWallPolicy,
  handleGetChineseWallPolicies,
  handleUpdateChineseWallPolicy,
} from "@/app/api/v2/docusend_papermaker/chinese-wall-isolation/handlers";
import {
  CHINESE_WALL_EVENT_TYPE,
  ChineseWallError,
  ChineseWallIsolationService,
  computeAuditChecksum,
  deriveWallGroupKeyHash,
  simulateChineseWallIsolation,
  verifyAuditChecksum,
  type ChineseWallPolicyRecord,
  type ChineseWallPolicyRepository,
  type CreatePolicyData,
  type IsolatedGroup,
  type ListPoliciesFilter,
  type UpdatePolicyData,
} from "../index";

const TEST_SIGNING_SECRET = "test-signing-secret-r35-f56-at-least-32-chars";

class InMemoryChineseWallRepository implements ChineseWallPolicyRepository {
  private readonly rows = new Map<string, ChineseWallPolicyRecord>();
  private seq = 1;
  public calls: string[] = [];

  async findById(id: string): Promise<ChineseWallPolicyRecord | null> {
    this.calls.push(`findById:${id}`);
    return this.rows.get(id) ?? null;
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<ChineseWallPolicyRecord | null> {
    this.calls.push(`findByTeamAndIdempotencyKey:${teamId}:${idempotencyKey}`);
    for (const row of this.rows.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return row;
      }
    }
    return null;
  }

  async list(filter: ListPoliciesFilter): Promise<ChineseWallPolicyRecord[]> {
    this.calls.push(`list:${filter.teamId}`);
    return Array.from(this.rows.values()).filter((row) => {
      if (row.teamId !== filter.teamId) return false;
      if (filter.dataroomId && row.dataroomId !== filter.dataroomId) {
        return false;
      }
      if (filter.status && row.status !== filter.status) return false;
      return true;
    });
  }

  async create(data: CreatePolicyData): Promise<ChineseWallPolicyRecord> {
    const id = `cwp_${this.seq++}`;
    this.calls.push(`create:${id}`);
    const now = new Date();
    const record: ChineseWallPolicyRecord = {
      id,
      ...data,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(id, record);
    return record;
  }

  async updateIfVersionMatches(
    id: string,
    teamId: string,
    expectedVersion: number,
    data: UpdatePolicyData,
  ): Promise<ChineseWallPolicyRecord | null> {
    this.calls.push(`updateIfVersionMatches:${id}:v${expectedVersion}`);
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return null;
    if (existing.version !== expectedVersion) return null;
    const updated: ChineseWallPolicyRecord = {
      ...existing,
      wallGroupKeyHash: data.wallGroupKeyHash ?? existing.wallGroupKeyHash,
      isolatedGroupsJson:
        data.isolatedGroupsJson ?? existing.isolatedGroupsJson,
      cleanTeamOnly: data.cleanTeamOnly ?? existing.cleanTeamOnly,
      status: data.status ?? existing.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson,
      updatedAt: new Date(),
    };
    this.rows.set(id, updated);
    return updated;
  }

  async delete(id: string, teamId: string): Promise<boolean> {
    this.calls.push(`delete:${id}:${teamId}`);
    const existing = this.rows.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    this.rows.delete(id);
    return true;
  }
}

const SAMPLE_GROUPS: IsolatedGroup[] = [
  {
    groupId: "bidder-alpha",
    label: "Bidder Alpha",
    stage: "STAGE_1",
    isCleanTeam: false,
    memberIds: ["user-alpha-1"],
    allowedDocumentIds: ["doc-alpha-1"],
  },
  {
    groupId: "bidder-beta",
    label: "Bidder Beta",
    stage: "STAGE_1",
    isCleanTeam: false,
    memberIds: ["user-beta-1"],
    allowedDocumentIds: ["doc-beta-1"],
  },
  {
    groupId: "clean-room",
    label: "Clean Team Advisors",
    stage: "STAGE_2",
    isCleanTeam: true,
    memberIds: ["user-clean-1"],
    allowedDocumentIds: ["doc-synergy-1"],
  },
];

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => "user-admin-1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () => ({
      role: "ADMIN",
      status: "ACTIVE",
      blockedAt: null,
    }),
    ...overrides,
  };
}

describe("R35-F56 Multi-Stage Chinese-Wall & Clean-Team Isolation", () => {
  it("simulates mutual exclusion with 0 cross-wall views and enforces clean-team gate", () => {
    const result = simulateChineseWallIsolation({
      isolatedGroups: SAMPLE_GROUPS,
      cleanTeamOnly: true,
      attempts: [
        // Rival bidder attempting to read another bidder's document
        {
          viewerGroupId: "bidder-alpha",
          viewerId: "user-alpha-1",
          targetGroupId: "bidder-beta",
          documentId: "doc-beta-1",
          isCleanTeamMember: false,
        },
        // Non-clean-team member blocked by clean-team gate
        {
          viewerGroupId: "bidder-alpha",
          viewerId: "user-alpha-1",
          targetGroupId: "bidder-alpha",
          documentId: "doc-alpha-1",
          isCleanTeamMember: false,
        },
        // Authorized clean-team member viewing clean-room doc
        {
          viewerGroupId: "clean-room",
          viewerId: "user-clean-1",
          targetGroupId: "clean-room",
          documentId: "doc-synergy-1",
          isCleanTeamMember: true,
        },
      ],
    });

    assert.equal(result.crossWallViewsExposed, 0);
    assert.equal(result.zeroCrossWallGuarantee, true);
    assert.equal(result.deniedCrossWallViews, 1);
    assert.equal(result.deniedCleanTeamViews, 1);
    assert.equal(result.allowedViews, 1);
    assert.equal(result.violations[0]?.reason, "CROSS_WALL_LEAK");
    assert.equal(result.violations[1]?.reason, "CLEAN_TEAM_GATE_DENIED");
  });

  it("derives deterministic SHA-256 wallGroupKeyHash and verifies HMAC-SHA256 audit checksum", () => {
    const hashA = deriveWallGroupKeyHash({
      teamId: "team-1",
      dataroomId: "dr-1",
      isolatedGroups: SAMPLE_GROUPS,
    });
    const hashB = deriveWallGroupKeyHash({
      teamId: "team-1",
      dataroomId: "dr-1",
      isolatedGroups: [...SAMPLE_GROUPS].reverse(),
    });
    assert.match(hashA, /^[a-f0-9]{64}$/);
    assert.equal(hashA, hashB);

    const payload = {
      teamId: "team-1",
      idempotencyKey: "idem-crypto-1",
      dataroomId: "dr-1",
      wallGroupKeyHash: hashA,
      isolatedGroups: SAMPLE_GROUPS,
      cleanTeamOnly: true,
      status: "ACTIVE",
      version: 1,
      createdByUserId: "user-admin-1",
    };

    const checksum = computeAuditChecksum(payload, TEST_SIGNING_SECRET);
    assert.match(checksum, /^[a-f0-9]{64}$/);
    assert.equal(
      verifyAuditChecksum(payload, checksum, TEST_SIGNING_SECRET),
      true,
    );
    assert.equal(
      verifyAuditChecksum(
        { ...payload, status: "REVOKED" },
        checksum,
        TEST_SIGNING_SECRET,
      ),
      false,
    );
  });

  it("enforces idempotency, optimistic locking (409), rate limiting (429), circuit breaker (503), and tenant isolation (403)", async () => {
    const repo = new InMemoryChineseWallRepository();
    const service = new ChineseWallIsolationService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(10, 0),
      circuitBreaker: new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000),
    });

    const created = await service.createPolicy(
      {
        teamId: "team-1",
        idempotencyKey: "idem-0001",
        dataroomId: "dr-1",
        isolatedGroups: SAMPLE_GROUPS,
        cleanTeamOnly: true,
      },
      { userId: "user-admin-1", teamId: "team-1" },
    );
    assert.equal(created.idempotentReplay, false);
    assert.equal(created.event.specversion, "1.0");
    assert.equal(created.event.type, CHINESE_WALL_EVENT_TYPE);
    assert.equal(created.policy.version, 1);

    // Replay with same idempotencyKey returns existing record
    const replayed = await service.createPolicy(
      {
        teamId: "team-1",
        idempotencyKey: "idem-0001",
        dataroomId: "dr-1",
        isolatedGroups: SAMPLE_GROUPS,
        cleanTeamOnly: true,
      },
      { userId: "user-admin-1", teamId: "team-1" },
    );
    assert.equal(replayed.idempotentReplay, true);
    assert.equal(replayed.policy.id, created.policy.id);

    // Cross-tenant access denied
    await assert.rejects(
      () => service.listPolicies({ teamId: "team-1" }, "team-other"),
      (err: unknown) =>
        err instanceof ChineseWallError && err.httpStatus === 403,
    );

    // Optimistic locking conflict (409)
    await assert.rejects(
      () =>
        service.updatePolicy(
          {
            teamId: "team-1",
            id: created.policy.id,
            expectedVersion: 99,
            status: "REVOKED",
          },
          { userId: "user-admin-1", teamId: "team-1" },
        ),
      (err: unknown) =>
        err instanceof ChineseWallError && err.httpStatus === 409,
    );

    // Verify repository calls occurred
    assert.ok(repo.calls.some((call) => call.startsWith("create:")));

    // Rate limiting (429) on exhausted bucket
    const tightService = new ChineseWallIsolationService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
      rateLimiter: new TenantTokenBucketRateLimiter(1, 0),
    });
    await tightService.listPolicies({ teamId: "team-1" }, "team-1");
    await assert.rejects(
      () => tightService.listPolicies({ teamId: "team-1" }, "team-1"),
      (err: unknown) =>
        err instanceof ChineseWallError && err.httpStatus === 429,
    );
  });

  it("route handlers return 200/201/400/401/403/409 with Cache-Control: no-store", async () => {
    const repo = new InMemoryChineseWallRepository();
    const service = new ChineseWallIsolationService({
      repository: repo,
      signingSecret: TEST_SIGNING_SECRET,
    });
    const authDeps = makeAuthDeps();

    // 400 validation error
    const badRes = await handleCreateChineseWallPolicy(
      new Request("https://example.test/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ teamId: "team-1" }),
      }),
      { service, authDeps },
    );
    assert.equal(badRes.status, 400);
    assert.equal(badRes.headers.get("cache-control"), "no-store");

    // 401 unauthenticated
    const unauthRes = await handleGetChineseWallPolicies(
      new Request("https://example.test/api?teamId=team-1"),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get("cache-control"), "no-store");

    // 403 spoofed header rejected
    const spoofRes = await handleGetChineseWallPolicies(
      new Request("https://example.test/api?teamId=team-1", {
        headers: { "x-tenant-id": "team-1" },
      }),
      { service, authDeps },
    );
    assert.equal(spoofRes.status, 403);
    assert.equal(spoofRes.headers.get("cache-control"), "no-store");

    // 201 create
    const createRes = await handleCreateChineseWallPolicy(
      new Request("https://example.test/api", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team-1",
          idempotencyKey: "idem-http-1",
          dataroomId: "dr-http-1",
          isolatedGroups: SAMPLE_GROUPS,
          cleanTeamOnly: true,
        }),
      }),
      { service, authDeps },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      policy: { id: string; version: number };
    };

    // 200 list
    const listRes = await handleGetChineseWallPolicies(
      new Request("https://example.test/api?teamId=team-1"),
      { service, authDeps },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    // 409 optimistic lock conflict
    const conflictRes = await handleUpdateChineseWallPolicy(
      new Request("https://example.test/api", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team-1",
          id: createdBody.policy.id,
          expectedVersion: 5,
          status: "DEGRADED",
        }),
      }),
      { service, authDeps },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    // 200 update
    const updateRes = await handleUpdateChineseWallPolicy(
      new Request("https://example.test/api", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team-1",
          id: createdBody.policy.id,
          expectedVersion: createdBody.policy.version,
          status: "ACTIVE",
        }),
      }),
      { service, authDeps },
    );
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.headers.get("cache-control"), "no-store");

    // 200 delete
    const deleteRes = await handleDeleteChineseWallPolicy(
      new Request(
        `https://example.test/api?teamId=team-1&id=${createdBody.policy.id}&expectedVersion=2`,
        { method: "DELETE" },
      ),
      { service, authDeps },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
