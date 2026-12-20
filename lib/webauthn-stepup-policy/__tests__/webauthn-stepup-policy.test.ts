import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  handleDeleteWebauthnStepupPolicy,
  handleGetWebauthnStepupPolicy,
  handlePatchWebauthnStepupPolicy,
  handlePostWebauthnStepupPolicy,
} from "@/app/api/v2/docusend_papermaker/webauthn-stepup-policy/handlers";
import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  EVENT_TYPE,
  FEATURE_ID,
  MAX_VERIFY_LATENCY_SLA_MS,
  WebauthnStepupPolicyService,
  WebauthnStepupServiceError,
  computePolicyAuditChecksum,
  evaluateStepupPolicy,
  verifyPolicyAuditChecksum,
  type CreateRepositoryRecord,
  type ListRepositoryFilter,
  type UpdateRepositoryRecord,
  type WebauthnStepupPolicyRecord,
  type WebauthnStepupPolicyRepository,
} from "@/lib/webauthn-stepup-policy";

const TEST_SECRET = "test-signing-secret-r35-f57-minimum-16-chars";

class InMemoryPolicyRepository implements WebauthnStepupPolicyRepository {
  private readonly store = new Map<string, WebauthnStepupPolicyRecord>();
  private counter = 0;

  async findById(
    id: string,
    teamId: string,
  ): Promise<WebauthnStepupPolicyRecord | null> {
    const row = this.store.get(id);
    if (!row || row.teamId !== teamId) return null;
    return { ...row };
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<WebauthnStepupPolicyRecord | null> {
    for (const row of this.store.values()) {
      if (row.teamId === teamId && row.idempotencyKey === idempotencyKey) {
        return { ...row };
      }
    }
    return null;
  }

  async listByTeam(
    filter: ListRepositoryFilter,
  ): Promise<WebauthnStepupPolicyRecord[]> {
    const items: WebauthnStepupPolicyRecord[] = [];
    for (const row of this.store.values()) {
      if (row.teamId !== filter.teamId) continue;
      if (filter.folderId !== undefined && row.folderId !== filter.folderId) {
        continue;
      }
      if (filter.status !== undefined && row.status !== filter.status) continue;
      items.push({ ...row });
    }
    return items;
  }

  async create(
    data: CreateRepositoryRecord,
  ): Promise<WebauthnStepupPolicyRecord> {
    this.counter += 1;
    const now = new Date();
    const record: WebauthnStepupPolicyRecord = {
      id: `pol_${this.counter}`,
      ...data,
      createdAt: now,
      updatedAt: now,
    };
    this.store.set(record.id, record);
    return { ...record };
  }

  async updateWithVersion(
    id: string,
    teamId: string,
    expectedVersion: number,
    data: UpdateRepositoryRecord,
  ): Promise<WebauthnStepupPolicyRecord | null> {
    const existing = this.store.get(id);
    if (!existing || existing.teamId !== teamId) return null;
    if (existing.version !== expectedVersion) return null;
    const next: WebauthnStepupPolicyRecord = {
      ...existing,
      folderId: data.folderId ?? existing.folderId,
      requireFido2: data.requireFido2 ?? existing.requireFido2,
      ssoDomain: data.ssoDomain ?? existing.ssoDomain,
      verifyLatencyMs: data.verifyLatencyMs ?? existing.verifyLatencyMs,
      status: data.status ?? existing.status,
      version: data.version,
      auditChecksum: data.auditChecksum,
      payloadJson: data.payloadJson ?? existing.payloadJson,
      updatedAt: new Date(),
    };
    this.store.set(id, next);
    return { ...next };
  }

  async deleteById(id: string, teamId: string): Promise<boolean> {
    const existing = this.store.get(id);
    if (!existing || existing.teamId !== teamId) return false;
    return this.store.delete(id);
  }
}

function makeAuthDeps(
  overrides: Partial<AuthDependencies> = {},
): AuthDependencies {
  return {
    getSessionUserId: async () => "user_admin_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_userId, teamId) =>
      teamId === "team_a"
        ? { role: "ADMIN", status: "ACTIVE", blockedAt: null }
        : null,
    ...overrides,
  };
}

describe("R35-F57 WebAuthn & Domain-SSO Step-Up Policy", () => {
  it("evaluates FIDO2/SSO domain match and <2000ms SLA", () => {
    const ok = evaluateStepupPolicy({
      policy: {
        folderId: "fld_legal",
        requireFido2: true,
        ssoDomain: "acme.com",
        verifyLatencyMs: 420,
        status: "ENFORCED",
      },
      userEmail: "alice@acme.com",
      hasFido2Assertion: true,
    });
    assert.equal(ok.allowed, true);
    assert.equal(ok.domainMatched, true);
    assert.equal(ok.fido2Satisfied, true);
    assert.equal(ok.slaWithinBudget, true);
    assert.equal(ok.recommendedStatus, "ENFORCED");

    const wrongDomain = evaluateStepupPolicy({
      policy: {
        folderId: "fld_legal",
        requireFido2: true,
        ssoDomain: "acme.com",
        verifyLatencyMs: 300,
        status: "ENFORCED",
      },
      userEmail: "mallory@evil.com",
      hasFido2Assertion: true,
    });
    assert.equal(wrongDomain.allowed, false);
    assert.equal(wrongDomain.domainMatched, false);

    const slowSla = evaluateStepupPolicy({
      policy: {
        folderId: "fld_legal",
        requireFido2: true,
        ssoDomain: "acme.com",
        verifyLatencyMs: MAX_VERIFY_LATENCY_SLA_MS,
        status: "ENFORCED",
      },
      userEmail: "alice@acme.com",
      hasFido2Assertion: true,
    });
    assert.equal(slowSla.allowed, false);
    assert.equal(slowSla.slaWithinBudget, false);
    assert.equal(slowSla.recommendedStatus, "DEGRADED");

    const missingFido2 = evaluateStepupPolicy({
      policy: {
        folderId: "fld_legal",
        requireFido2: true,
        ssoDomain: "acme.com",
        verifyLatencyMs: 300,
        status: "ENFORCED",
      },
      userEmail: "alice@acme.com",
      hasFido2Assertion: false,
    });
    assert.equal(missingFido2.allowed, false);
    assert.equal(missingFido2.fido2Satisfied, false);
  });

  it("computes and verifies HMAC-SHA256 audit checksums", () => {
    const payload = {
      teamId: "team_a",
      idempotencyKey: "idem-1",
      folderId: "fld_sec",
      requireFido2: true,
      ssoDomain: "acme.com",
      verifyLatencyMs: 450,
      status: "ENFORCED",
      version: 1,
      createdByUserId: "user_admin_1",
    };
    const checksum = computePolicyAuditChecksum(payload, TEST_SECRET);
    assert.equal(checksum.length, 64);
    assert.equal(
      verifyPolicyAuditChecksum(payload, checksum, TEST_SECRET),
      true,
    );
    assert.equal(
      verifyPolicyAuditChecksum(
        { ...payload, ssoDomain: "tampered.com" },
        checksum,
        TEST_SECRET,
      ),
      false,
    );
  });

  it("supports idempotency replay, optimistic locking 409, and tenant isolation", async () => {
    const repo = new InMemoryPolicyRepository();
    const service = new WebauthnStepupPolicyService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const first = await service.createPolicy(
      {
        teamId: "team_a",
        idempotencyKey: "idem-create-1",
        folderId: "fld_1",
        ssoDomain: "acme.com",
        verifyLatencyMs: 500,
      },
      "user_admin_1",
    );
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.event.type, EVENT_TYPE);
    assert.equal(first.event.data.featureId, FEATURE_ID);

    const replay = await service.createPolicy(
      {
        teamId: "team_a",
        idempotencyKey: "idem-create-1",
        folderId: "fld_1",
        ssoDomain: "acme.com",
        verifyLatencyMs: 500,
      },
      "user_admin_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.data.id, first.data.id);

    const updated = await service.updatePolicy(
      {
        id: first.data.id,
        teamId: "team_a",
        expectedVersion: 1,
        status: "OPTIONAL",
      },
      "user_admin_1",
    );
    assert.equal(updated.data.version, 2);
    assert.equal(updated.data.status, "OPTIONAL");

    await assert.rejects(
      () =>
        service.updatePolicy(
          {
            id: first.data.id,
            teamId: "team_a",
            expectedVersion: 1,
            status: "DISABLED",
          },
          "user_admin_1",
        ),
      (err: unknown) =>
        err instanceof WebauthnStepupServiceError && err.httpStatus === 409,
    );

    const tenantBList = await service.listPolicies("team_b");
    assert.equal(tenantBList.total, 0);
  });

  it("enforces rate limiter (429) and circuit breaker (503)", async () => {
    const repo = new InMemoryPolicyRepository();
    const rateLimiter = new TenantTokenBucketRateLimiter(1, 0.001);
    const service429 = new WebauthnStepupPolicyService({
      repository: repo,
      rateLimiter,
      signingSecret: TEST_SECRET,
    });

    await service429.listPolicies("team_rl");
    await assert.rejects(
      () => service429.listPolicies("team_rl"),
      (err: unknown) =>
        err instanceof WebauthnStepupServiceError && err.httpStatus === 429,
    );

    const failingRepo: WebauthnStepupPolicyRepository = {
      async findById() {
        throw new Error("DB down");
      },
      async findByIdempotencyKey() {
        throw new Error("DB down");
      },
      async listByTeam() {
        throw new Error("DB down");
      },
      async create() {
        throw new Error("DB down");
      },
      async updateWithVersion() {
        throw new Error("DB down");
      },
      async deleteById() {
        throw new Error("DB down");
      },
    };
    const breaker = new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    const serviceBreaker = new WebauthnStepupPolicyService({
      repository: failingRepo,
      circuitBreaker: breaker,
      signingSecret: TEST_SECRET,
    });

    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() => serviceBreaker.listPolicies("team_cb"));
    }
    await assert.rejects(
      () => serviceBreaker.listPolicies("team_cb"),
      (err: unknown) =>
        err instanceof WebauthnStepupServiceError && err.httpStatus === 503,
    );
  });

  it("handles route handlers 200/201/400/401/403/409 with Cache-Control: no-store", async () => {
    const repo = new InMemoryPolicyRepository();
    const service = new WebauthnStepupPolicyService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const baseUrl =
      "http://localhost/api/v2/docusend_papermaker/webauthn-stepup-policy";

    const badGet = await handleGetWebauthnStepupPolicy(new Request(baseUrl), {
      service,
      authDeps: makeAuthDeps(),
    });
    assert.equal(badGet.status, 400);
    assert.equal(badGet.headers.get("cache-control"), "no-store");

    const unauthGet = await handleGetWebauthnStepupPolicy(
      new Request(`${baseUrl}?teamId=team_a`),
      {
        service,
        authDeps: makeAuthDeps({ getSessionUserId: async () => null }),
      },
    );
    assert.equal(unauthGet.status, 401);
    assert.equal(unauthGet.headers.get("cache-control"), "no-store");

    const spoofedGet = await handleGetWebauthnStepupPolicy(
      new Request(`${baseUrl}?teamId=team_a`, {
        headers: { "x-tenant-id": "team_evil" },
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(spoofedGet.status, 403);
    assert.equal(spoofedGet.headers.get("cache-control"), "no-store");

    const createRes = await handlePostWebauthnStepupPolicy(
      new Request(baseUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId: "team_a",
          idempotencyKey: "idem-http-1",
          folderId: "fld_exec",
          ssoDomain: "acme.com",
          verifyLatencyMs: 380,
          requireFido2: true,
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      data: WebauthnStepupPolicyRecord;
      event: { type: string };
    };
    assert.equal(createdBody.event.type, EVENT_TYPE);

    const listRes = await handleGetWebauthnStepupPolicy(
      new Request(`${baseUrl}?teamId=team_a`),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "no-store");

    const patchRes = await handlePatchWebauthnStepupPolicy(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          teamId: "team_a",
          expectedVersion: 1,
          status: "DISABLED",
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    const conflictRes = await handlePatchWebauthnStepupPolicy(
      new Request(baseUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          teamId: "team_a",
          expectedVersion: 1,
          status: "ENFORCED",
        }),
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.headers.get("cache-control"), "no-store");

    const deleteRes = await handleDeleteWebauthnStepupPolicy(
      new Request(`${baseUrl}?id=${createdBody.data.id}&teamId=team_a`, {
        method: "DELETE",
      }),
      { service, authDeps: makeAuthDeps() },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });
});
